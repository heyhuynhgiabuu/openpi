import crypto from 'node:crypto'

export interface VapidKeyPair {
  /** Uncompressed 65-byte P-256 public key encoded as unpadded base64url. */
  readonly publicKey: string
  /** PKCS#8 DER-encoded P-256 private key bytes (must be encrypted at rest). */
  readonly privateKeyDer: Buffer
}

export interface ValidatedPushKeys {
  readonly p256dh: string
  readonly auth: string
  readonly p256dhBytes: Buffer
  readonly authBytes: Buffer
}

export const DEFAULT_VAPID_SUBJECT = 'https://github.com/heyhuynhgiabuu/openpi'
export const FIXED_PUSH_PADDING_BUCKET_BYTES = 128

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const RECORD_SIZE_BYTES = 4096
const MAX_VAPID_EXP_SECONDS = 12 * 3600

function isCanonicalBase64Url(value: string, expectedBytes: number): Buffer | null {
  if (!value || !BASE64URL_RE.test(value)) return null
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.byteLength !== expectedBytes) return null
  if (decoded.toString('base64url') !== value) return null
  return decoded
}

/** Generates a fresh P-256 VAPID keypair using Node's built-in `node:crypto`. */
export function generateVapidKeyPair(): VapidKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('Failed to export P-256 VAPID public key coordinates')
  }
  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ])
  if (rawPublic.byteLength !== 65) {
    throw new Error('Invalid uncompressed P-256 public key length')
  }
  const privateKeyDer = privateKey.export({ format: 'der', type: 'pkcs8' })
  if (!Buffer.isBuffer(privateKeyDer)) {
    throw new Error('Failed to export PKCS#8 VAPID private key')
  }
  return { publicKey: rawPublic.toString('base64url'), privateKeyDer }
}

function isDisallowedSubjectHost(host: string): boolean {
  const lower = host.toLowerCase()
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '[::1]' ||
    lower === '::1' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.invalid') ||
    lower.endsWith('.local')
  )
}

/**
 * Picks a push-service-compatible RFC 8292 `sub` claim from `allowedOrigins`
 * (Apple APNs rejects `mailto:...@localhost` and `.invalid`), falling back to a
 * valid public HTTPS URL.
 */
export function validateVapidSubject(allowedOrigins: readonly string[]): string {
  for (const raw of allowedOrigins) {
    try {
      const parsed = new URL(raw)
      if (parsed.protocol !== 'https:') continue
      if (parsed.username || parsed.password) continue
      if (isDisallowedSubjectHost(parsed.hostname)) continue
      return parsed.origin
    } catch {
      // Ignore invalid origin entries.
    }
  }
  return DEFAULT_VAPID_SUBJECT
}

/**
 * Validates canonical unpadded base64url Web Push subscription keys and verifies
 * that `p256dh` is a valid uncompressed on-curve P-256 point.
 */
export function validatePushKeys(p256dh: string, auth: string): ValidatedPushKeys | null {
  const p256dhBytes = isCanonicalBase64Url(p256dh, 65)
  const authBytes = isCanonicalBase64Url(auth, 16)
  if (!p256dhBytes || !authBytes || p256dhBytes[0] !== 0x04) return null
  try {
    const probe = crypto.createECDH('prime256v1')
    probe.generateKeys()
    probe.computeSecret(p256dhBytes)
  } catch {
    return null
  }
  return { p256dh, auth, p256dhBytes, authBytes }
}

/** Builds an RFC 8292 `Authorization: vapid t=..., k=...` header with IEEE P1363 ES256 signature. */
export function buildVapidAuthHeader(params: {
  readonly endpoint: string
  readonly subject: string
  readonly keys: VapidKeyPair
  readonly nowMs?: number
  readonly ttlSeconds?: number
}): string {
  const aud = new URL(params.endpoint).origin
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000)
  const ttl = Math.max(60, Math.min(params.ttlSeconds ?? 3600, MAX_VAPID_EXP_SECONDS))
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8').toString(
    'base64url'
  )
  const claims = Buffer.from(
    JSON.stringify({ aud, exp: nowSec + ttl, sub: params.subject }),
    'utf8'
  ).toString('base64url')
  const signingInput = `${header}.${claims}`
  const privateKey = crypto.createPrivateKey({
    key: params.keys.privateKeyDer,
    format: 'der',
    type: 'pkcs8',
  })
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  })
  if (sig.byteLength !== 64) {
    throw new Error(`Expected 64-byte IEEE P1363 ES256 signature, got ${sig.byteLength}`)
  }
  return `vapid t=${signingInput}.${sig.toString('base64url')}, k=${params.keys.publicKey}`
}

/**
 * Encrypts a Web Push payload using RFC 8291 (`aes128gcm`) with a fixed 128-byte
 * padded plaintext bucket so ciphertext length never leaks event type.
 */
export function encryptWebPushPayload(
  plaintext: string | Buffer,
  p256dh: string,
  auth: string
): Buffer {
  const validated = validatePushKeys(p256dh, auth)
  if (!validated) {
    throw new Error('Invalid Web Push subscription keys')
  }
  const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8')
  if (plainBuf.byteLength + 1 > FIXED_PUSH_PADDING_BUCKET_BYTES) {
    throw new Error(
      `Push payload exceeds fixed ${FIXED_PUSH_PADDING_BUCKET_BYTES - 1}-byte opaque budget`
    )
  }

  const serverEcdh = crypto.createECDH('prime256v1')
  serverEcdh.generateKeys()
  const serverPublic = serverEcdh.getPublicKey()
  const sharedSecret = serverEcdh.computeSecret(validated.p256dhBytes)
  const salt = crypto.randomBytes(16)

  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    validated.p256dhBytes,
    serverPublic,
  ])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, validated.authBytes, keyInfo, 32))
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  )
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  )

  const padded = Buffer.alloc(FIXED_PUSH_PADDING_BUCKET_BYTES, 0)
  plainBuf.copy(padded, 0)
  padded[plainBuf.byteLength] = 0x02

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce)
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()])

  const header = Buffer.alloc(16 + 4 + 1 + serverPublic.byteLength)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE_BYTES, 16)
  header.writeUInt8(serverPublic.byteLength, 20)
  serverPublic.copy(header, 21)

  return Buffer.concat([header, ciphertext])
}
