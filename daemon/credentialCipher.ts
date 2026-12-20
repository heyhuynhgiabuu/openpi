import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'

export const AES_GCM_PREFIX = 'aes-256-gcm:'
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
const KEY_ID_HASH_DOMAIN = 'openpi-key-id:'

export interface KeyringEntry {
  readonly keyId: string
  readonly key: Buffer
}

export interface AesGcmCipherOptions {
  readonly active: KeyringEntry
  readonly previous?: readonly KeyringEntry[]
  readonly legacyFallback?: CredentialCipher
}

export type EnvelopeInspection =
  | { readonly format: 'aes-256-gcm'; readonly keyId: string }
  | { readonly format: 'legacy' }

export interface VersionedCredentialCipher extends CredentialCipher {
  readonly activeKeyId: string | null
  inspectEnvelope(blob: Buffer): EnvelopeInspection
}

/** Deterministic non-secret key identifier derived from a 32-byte key. */
export function deriveKeyId(key: Buffer): string {
  if (key.length !== KEY_BYTES) {
    throw new Error(`Master key must be exactly ${KEY_BYTES} bytes`)
  }
  return createHash('sha256').update(KEY_ID_HASH_DOMAIN).update(key).digest('hex').slice(0, 8)
}

export function isAesGcmEnvelope(blob: Buffer): boolean {
  const prefix = Buffer.from(AES_GCM_PREFIX, 'ascii')
  if (blob.length < prefix.length) return false
  return blob.subarray(0, prefix.length).equals(prefix)
}

function validateKeyEntry(entry: KeyringEntry): { keyId: string; key: Buffer } {
  if (!KEY_ID_RE.test(entry.keyId)) {
    throw new Error('Credential keyId must match /^[A-Za-z0-9_-]{1,32}$/')
  }
  if (!Buffer.isBuffer(entry.key) || entry.key.length !== KEY_BYTES) {
    throw new Error(`Credential key "${entry.keyId}" must be a ${KEY_BYTES}-byte Buffer`)
  }
  return { keyId: entry.keyId, key: Buffer.from(entry.key) }
}

interface ParsedEnvelope {
  readonly keyId: string
  readonly iv: Buffer
  readonly tag: Buffer
  readonly ciphertext: Buffer
}

function parseEnvelope(blob: Buffer): ParsedEnvelope {
  const text = blob.toString('utf8')
  const parts = text.split(':')
  if (parts.length !== 5 || parts[0] !== 'aes-256-gcm') {
    throw new Error('Malformed encrypted credential envelope')
  }
  const [, keyId, ivB64, tagB64, ctB64] = parts
  if (!KEY_ID_RE.test(keyId)) {
    throw new Error('Malformed encrypted credential envelope keyId')
  }
  if (!BASE64URL_RE.test(ivB64) || !BASE64URL_RE.test(tagB64)) {
    throw new Error('Malformed encrypted credential envelope encoding')
  }
  if (ctB64.length > 0 && !BASE64URL_RE.test(ctB64)) {
    throw new Error('Malformed encrypted credential envelope ciphertext')
  }
  const iv = Buffer.from(ivB64, 'base64url')
  const tag = Buffer.from(tagB64, 'base64url')
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Malformed encrypted credential envelope lengths')
  }
  if (iv.toString('base64url') !== ivB64 || tag.toString('base64url') !== tagB64) {
    throw new Error('Malformed encrypted credential envelope non-canonical encoding')
  }
  const ciphertext = ctB64.length === 0 ? Buffer.alloc(0) : Buffer.from(ctB64, 'base64url')
  if (ciphertext.toString('base64url') !== ctB64) {
    throw new Error('Malformed encrypted credential envelope non-canonical ciphertext')
  }
  return { keyId, iv, tag, ciphertext }
}

function inspectEnvelopeHeader(blob: Buffer): EnvelopeInspection {
  if (!isAesGcmEnvelope(blob)) return { format: 'legacy' }
  const envelope = parseEnvelope(blob)
  return { format: 'aes-256-gcm', keyId: envelope.keyId }
}

/**
 * Versioned AES-256-GCM keyring cipher.
 *
 * Security invariant: blobs carrying the `aes-256-gcm:` prefix are NEVER
 * delegated to `legacyFallback` on parse failure, unknown `keyId`, or tag mismatch.
 */
export function createAesGcmCredentialCipher(
  options: AesGcmCipherOptions
): VersionedCredentialCipher {
  const active = validateKeyEntry(options.active)
  const keys = new Map<string, Buffer>([[active.keyId, active.key]])
  for (const prev of options.previous ?? []) {
    const validated = validateKeyEntry(prev)
    if (keys.has(validated.keyId)) {
      throw new Error(`Duplicate credential keyId "${validated.keyId}"`)
    }
    keys.set(validated.keyId, validated.key)
  }
  const legacyFallback = options.legacyFallback

  return {
    activeKeyId: active.keyId,
    isAvailable: async () => true,
    inspectEnvelope: inspectEnvelopeHeader,
    async encrypt(plaintext: string): Promise<Buffer> {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', active.key, iv, { authTagLength: TAG_BYTES })
      cipher.setAAD(Buffer.from(`${AES_GCM_PREFIX}${active.keyId}`, 'utf8'))
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.from(
        `${AES_GCM_PREFIX}${active.keyId}:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`,
        'utf8'
      )
    },
    async decrypt(ciphertext: Buffer): Promise<string> {
      if (!isAesGcmEnvelope(ciphertext)) {
        if (!legacyFallback) {
          throw new Error('Legacy credential blob requires a fallback cipher')
        }
        return legacyFallback.decrypt(ciphertext)
      }
      const envelope = parseEnvelope(ciphertext)
      const key = keys.get(envelope.keyId)
      if (!key) {
        throw new Error(`Unknown credential keyId "${envelope.keyId}"`)
      }
      const decipher = createDecipheriv('aes-256-gcm', key, envelope.iv, {
        authTagLength: TAG_BYTES,
      })
      decipher.setAAD(Buffer.from(`${AES_GCM_PREFIX}${envelope.keyId}`, 'utf8'))
      decipher.setAuthTag(envelope.tag)
      const plaintext = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()])
      return plaintext.toString('utf8')
    },
  }
}

export function createUnavailableCredentialCipher(
  reason = 'Headless credential encryption is unavailable; refusing plaintext'
): VersionedCredentialCipher {
  return {
    activeKeyId: null,
    isAvailable: async () => false,
    inspectEnvelope: inspectEnvelopeHeader,
    async encrypt(): Promise<Buffer> {
      throw new Error(reason)
    },
    async decrypt(): Promise<string> {
      throw new Error(reason)
    },
  }
}
