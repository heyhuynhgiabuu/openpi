import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import fs from 'node:fs'
import { z } from 'zod'

export const MIN_BACKUP_PASSPHRASE_LENGTH = 12

const KEY_AAD = Buffer.from('openpi-backup-key-v1', 'utf8')
const SCRYPT_N = 131_072
const SCRYPT_R = 8
const SCRYPT_P = 1
// Node's default scrypt maxmem (32 MiB) rejects N=2^17, r=8 (requires ~128 MiB).
const SCRYPT_MAXMEM = 256 * 1024 * 1024
const KEY_BYTES = 32
const SALT_BYTES = 16
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

const encryptedKeyEnvelopeSchema = z
  .object({
    v: z.literal(1),
    kdf: z.literal('scrypt'),
    N: z.literal(SCRYPT_N),
    r: z.literal(SCRYPT_R),
    p: z.literal(SCRYPT_P),
    salt: z.string().min(1),
    iv: z.string().min(1),
    tag: z.string().min(1),
    ciphertext: z.string().min(1),
  })
  .strict()

function decodeCanonicalBase64(value: string): Buffer {
  if (!BASE64_RE.test(value)) {
    throw new Error('Unsupported or malformed master.key.enc envelope.')
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value) {
    throw new Error('Unsupported or malformed master.key.enc envelope.')
  }
  return bytes
}

export type EncryptedKeyEnvelope = z.infer<typeof encryptedKeyEnvelopeSchema>

export function assertBackupPassphrase(passphrase: string | undefined): string {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters.`
    )
  }
  return passphrase
}

export function encryptKeyMaterial(keyBytes: Buffer, passphrase: string): EncryptedKeyEnvelope {
  assertBackupPassphrase(passphrase)
  if (keyBytes.length !== KEY_BYTES) {
    throw new Error(`Master key must be exactly ${KEY_BYTES} bytes`)
  }
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const derived = scryptSync(passphrase, salt, KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  })
  try {
    const cipher = createCipheriv('aes-256-gcm', derived, iv)
    cipher.setAAD(KEY_AAD)
    const ciphertext = Buffer.concat([cipher.update(keyBytes), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      v: 1,
      kdf: 'scrypt',
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    }
  } finally {
    derived.fill(0)
  }
}

export function decryptKeyMaterial(rawJson: string, passphrase: string): Buffer {
  assertBackupPassphrase(passphrase)
  let raw: unknown
  try {
    raw = JSON.parse(rawJson)
  } catch {
    throw new Error('Invalid master.key.enc format.')
  }
  const parsed = encryptedKeyEnvelopeSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error('Unsupported or malformed master.key.enc envelope.')
  }
  const env = parsed.data
  const salt = decodeCanonicalBase64(env.salt)
  const iv = decodeCanonicalBase64(env.iv)
  const tag = decodeCanonicalBase64(env.tag)
  const ciphertext = decodeCanonicalBase64(env.ciphertext)
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) {
    throw new Error('Unsupported or malformed master.key.enc envelope.')
  }
  const derived = scryptSync(passphrase, salt, KEY_BYTES, {
    N: env.N,
    r: env.r,
    p: env.p,
    maxmem: SCRYPT_MAXMEM,
  })
  try {
    const decipher = createDecipheriv('aes-256-gcm', derived, iv, {
      authTagLength: AUTH_TAG_BYTES,
    })
    decipher.setAAD(KEY_AAD)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    if (plaintext.length !== KEY_BYTES) {
      plaintext.fill(0)
      throw new Error('Decrypted master key has unexpected length.')
    }
    return plaintext
  } catch (err) {
    if (err instanceof Error && err.message.includes('unexpected length')) throw err
    throw new Error('Wrong backup passphrase or tampered master.key.enc.')
  } finally {
    derived.fill(0)
  }
}

export interface FileDigest {
  readonly sha256: string
  readonly bytes: number
}

export function sha256File(filePath: string): FileDigest {
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      throw new Error(`Refusing to hash non-regular file: ${filePath}`)
    }
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(64 * 1024)
    let bytes = 0
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, null)
      if (read <= 0) break
      hash.update(buf.subarray(0, read))
      bytes += read
    }
    return { sha256: hash.digest('hex'), bytes }
  } finally {
    fs.closeSync(fd)
  }
}
