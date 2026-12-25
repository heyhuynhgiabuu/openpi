import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  buildVapidAuthHeader,
  DEFAULT_VAPID_SUBJECT,
  encryptWebPushPayload,
  FIXED_PUSH_PADDING_BUCKET_BYTES,
  generateVapidKeyPair,
  validatePushKeys,
  validateVapidSubject,
} from '../server/remote/webPushCrypto'

function decryptAes128Gcm(
  body: Buffer,
  uaEcdh: crypto.ECDH,
  authSecret: Buffer
): { plaintext: string; paddedLength: number } {
  const salt = body.subarray(0, 16)
  const rs = body.readUInt32BE(16)
  expect(rs).toBe(4096)
  const idlen = body.readUInt8(20)
  expect(idlen).toBe(65)
  const asPublic = body.subarray(21, 21 + idlen)
  const encrypted = body.subarray(21 + idlen)
  const authTag = encrypted.subarray(encrypted.byteLength - 16)
  const ciphertext = encrypted.subarray(0, encrypted.byteLength - 16)

  const uaPublic = uaEcdh.getPublicKey()
  const sharedSecret = uaEcdh.computeSecret(asPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  )
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  )

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(authTag)
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  let end = padded.byteLength - 1
  while (end >= 0 && padded[end] === 0) end -= 1
  expect(padded[end]).toBe(0x02)
  return {
    plaintext: padded.subarray(0, end).toString('utf8'),
    paddedLength: padded.byteLength,
  }
}

describe('webPushCrypto (RFC 8291 & RFC 8292)', () => {
  it('generates valid P-256 VAPID keys and signs verifiable IEEE P1363 ES256 JWTs', () => {
    const keys = generateVapidKeyPair()
    const pubBytes = Buffer.from(keys.publicKey, 'base64url')
    expect(pubBytes.byteLength).toBe(65)
    expect(pubBytes[0]).toBe(0x04)

    const nowMs = 1_760_000_000_000
    const authHeader = buildVapidAuthHeader({
      endpoint: 'https://web.push.apple.com/Q12345',
      subject: 'https://coca.hbuu.tech',
      keys,
      nowMs,
      ttlSeconds: 7200,
    })
    expect(authHeader.startsWith('vapid t=')).toBe(true)
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authHeader)
    expect(match).not.toBeNull()
    const [, jwt = '', k = ''] = match ?? []
    expect(k).toBe(keys.publicKey)

    const [hB64 = '', cB64 = '', sB64 = ''] = jwt.split('.')
    const claims = JSON.parse(Buffer.from(cB64, 'base64url').toString('utf8')) as {
      aud: string
      exp: number
      sub: string
    }
    expect(claims.aud).toBe('https://web.push.apple.com')
    expect(claims.sub).toBe('https://coca.hbuu.tech')
    expect(claims.exp).toBe(Math.floor(nowMs / 1000) + 7200)

    const sig = Buffer.from(sB64, 'base64url')
    expect(sig.byteLength).toBe(64)

    const verifyKey = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubBytes.subarray(1, 33).toString('base64url'),
        y: pubBytes.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    })
    expect(
      crypto.verify(
        'sha256',
        Buffer.from(`${hB64}.${cB64}`, 'utf8'),
        {
          key: verifyKey,
          dsaEncoding: 'ieee-p1363',
        },
        sig
      )
    ).toBe(true)
  })

  it('derives Apple-compatible VAPID subjects and rejects loopback/.invalid origins', () => {
    expect(
      validateVapidSubject([
        'http://127.0.0.1:8788',
        'https://localhost:8788',
        'https://dev.invalid',
        'https://coca.hbuu.tech/path',
      ])
    ).toBe('https://coca.hbuu.tech')
    expect(validateVapidSubject(['http://localhost:8788', 'https://box.local'])).toBe(
      DEFAULT_VAPID_SUBJECT
    )
  })

  it('validates canonical unpadded on-curve P-256 keys and rejects invalid/off-curve keys', () => {
    const ecdh = crypto.createECDH('prime256v1')
    ecdh.generateKeys()
    const p256dh = ecdh.getPublicKey().toString('base64url')
    const auth = crypto.randomBytes(16).toString('base64url')
    expect(validatePushKeys(p256dh, auth)).not.toBeNull()

    // Non-canonical padding rejected
    expect(validatePushKeys(`${p256dh}=`, auth)).toBeNull()
    // Wrong auth length rejected
    expect(validatePushKeys(p256dh, crypto.randomBytes(15).toString('base64url'))).toBeNull()
    // Off-curve point (0x04 followed by all 0xff) rejected
    const offCurve = Buffer.alloc(65, 0xff)
    offCurve[0] = 0x04
    expect(validatePushKeys(offCurve.toString('base64url'), auth)).toBeNull()
  })

  it('encrypts RFC 8291 aes128gcm round-trip with fixed 128-byte padded ciphertext length', () => {
    const uaEcdh = crypto.createECDH('prime256v1')
    uaEcdh.generateKeys()
    const p256dh = uaEcdh.getPublicKey().toString('base64url')
    const authSecret = crypto.randomBytes(16)
    const auth = authSecret.toString('base64url')

    const msgA = JSON.stringify({ kind: 'gate', tag: 'g1' })
    const msgB = JSON.stringify({ kind: 'inbox', tag: 'coca-inbox-longer-tag-name' })
    const encA = encryptWebPushPayload(msgA, p256dh, auth)
    const encB = encryptWebPushPayload(msgB, p256dh, auth)

    // Fixed bucket guarantees identical ciphertext length regardless of event kind.
    expect(encA.byteLength).toBe(86 + FIXED_PUSH_PADDING_BUCKET_BYTES + 16)
    expect(encB.byteLength).toBe(encA.byteLength)

    const decA = decryptAes128Gcm(encA, uaEcdh, authSecret)
    const decB = decryptAes128Gcm(encB, uaEcdh, authSecret)
    expect(decA).toEqual({ plaintext: msgA, paddedLength: FIXED_PUSH_PADDING_BUCKET_BYTES })
    expect(decB).toEqual({ plaintext: msgB, paddedLength: FIXED_PUSH_PADDING_BUCKET_BYTES })
  })
})
