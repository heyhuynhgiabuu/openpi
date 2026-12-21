import fs from 'node:fs'
import path from 'node:path'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import {
  createAesGcmCredentialCipher,
  createUnavailableCredentialCipher,
  deriveKeyId,
  type KeyringEntry,
  type VersionedCredentialCipher,
} from './credentialCipher'

const KEY_BYTES = 32
const MAX_KEY_FILE_BYTES = 128
const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/
const BASE64_STD_RE = /^[A-Za-z0-9+/]{43}=?$/
const BASE64_URL_RE = /^[A-Za-z0-9_-]{43}$/

export type HeadlessCipherSource = 'key_file' | 'credentials_dir' | 'env' | 'unavailable'

export interface LoadHeadlessCipherOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly keyFile?: string
  readonly keyId?: string
  readonly previousKeys?: readonly KeyringEntry[]
  readonly legacyFallback?: CredentialCipher
}

export interface LoadedHeadlessCipher {
  readonly cipher: VersionedCredentialCipher
  readonly source: HeadlessCipherSource
}

function decodeCanonicalBase64(text: string): Buffer | null {
  if (BASE64_STD_RE.test(text)) {
    const decoded = Buffer.from(text, 'base64')
    if (
      decoded.length === KEY_BYTES &&
      decoded.toString('base64').replace(/=+$/, '') === text.replace(/=+$/, '')
    ) {
      return decoded
    }
    return null
  }
  if (BASE64_URL_RE.test(text)) {
    const decoded = Buffer.from(text, 'base64url')
    if (decoded.length === KEY_BYTES && decoded.toString('base64url') === text) {
      return decoded
    }
    return null
  }
  return null
}

/** Parse exact 32-byte key material (64 hex chars, canonical base64/base64url, or raw 32 bytes). */
export function parseMasterKeyMaterial(raw: Buffer | string): Buffer {
  const text = (typeof raw === 'string' ? raw : raw.toString('utf8')).replace(/\r?\n$/, '')
  if (HEX_KEY_RE.test(text)) return Buffer.from(text, 'hex')
  const base64Key = decodeCanonicalBase64(text)
  if (base64Key) return base64Key
  if (Buffer.isBuffer(raw) && raw.length === KEY_BYTES) return Buffer.from(raw)
  throw new Error(
    'Master key must decode to exactly 32 bytes (64 hex chars, base64, or raw 32 bytes)'
  )
}

/**
 * Read a master key file without following symlinks and enforce owner-only permissions on POSIX.
 * Windows `stat.mode` synthesizes `0o666` bits, so the POSIX permission check is skipped on `win32`.
 */
export function readMasterKeyFile(
  filePath: string,
  options?: { readonly platform?: NodeJS.Platform }
): Buffer {
  const platform = options?.platform ?? process.platform
  const linkStat = fs.lstatSync(filePath, { bigint: true })
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error('Key file must be a regular file (symlinks are rejected)')
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile()) {
      throw new Error('Key file must be a regular file')
    }
    if (stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error('Key file changed while opening (possible symlink swap)')
    }
    if (stat.size === 0n || stat.size > BigInt(MAX_KEY_FILE_BYTES)) {
      throw new Error(`Key file size must be between 1 and ${MAX_KEY_FILE_BYTES} bytes`)
    }
    const size = Number(stat.size)
    if (platform !== 'win32' && (stat.mode & 0o077n) !== 0n) {
      throw new Error('Key file must not be group or world accessible; run chmod 600')
    }
    const buf = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const read = fs.readSync(fd, buf, offset, size - offset, offset)
      if (read === 0) break
      offset += read
    }
    return parseMasterKeyMaterial(buf.subarray(0, offset))
  } finally {
    fs.closeSync(fd)
  }
}

export function loadHeadlessCredentialCipher(
  options?: LoadHeadlessCipherOptions
): LoadedHeadlessCipher {
  const env = options?.env ?? process.env
  const platform = options?.platform ?? process.platform
  // Snapshot and erase OPENPI_MASTER_KEY immediately so malformed or shadowed keys never linger.
  const rawEnvKey = env.OPENPI_MASTER_KEY
  delete env.OPENPI_MASTER_KEY

  const explicitKeyFile = env.OPENPI_KEY_FILE?.trim()
  if (explicitKeyFile) {
    const key = readMasterKeyFile(explicitKeyFile, { platform })
    return {
      source: 'key_file',
      cipher: createAesGcmCredentialCipher({
        active: { keyId: options?.keyId ?? deriveKeyId(key), key },
        previous: options?.previousKeys,
        legacyFallback: options?.legacyFallback,
      }),
    }
  }

  const credsDir = env.CREDENTIALS_DIRECTORY?.trim()
  if (credsDir) {
    const candidate = path.join(credsDir, 'openpi-master-key')
    let exists = false
    try {
      fs.lstatSync(candidate)
      exists = true
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code !== 'ENOENT') throw error
    }
    if (exists) {
      const key = readMasterKeyFile(candidate, { platform })
      return {
        source: 'credentials_dir',
        cipher: createAesGcmCredentialCipher({
          active: { keyId: options?.keyId ?? deriveKeyId(key), key },
          previous: options?.previousKeys,
          legacyFallback: options?.legacyFallback,
        }),
      }
    }
  }

  const configuredKeyFile = options?.keyFile?.trim()
  if (configuredKeyFile) {
    const key = readMasterKeyFile(configuredKeyFile, { platform })
    return {
      source: 'key_file',
      cipher: createAesGcmCredentialCipher({
        active: { keyId: options?.keyId ?? deriveKeyId(key), key },
        previous: options?.previousKeys,
        legacyFallback: options?.legacyFallback,
      }),
    }
  }

  if (typeof rawEnvKey === 'string' && rawEnvKey.trim().length > 0) {
    const key = parseMasterKeyMaterial(rawEnvKey.trim())
    return {
      source: 'env',
      cipher: createAesGcmCredentialCipher({
        active: { keyId: options?.keyId ?? deriveKeyId(key), key },
        previous: options?.previousKeys,
        legacyFallback: options?.legacyFallback,
      }),
    }
  }

  return {
    source: 'unavailable',
    cipher: createUnavailableCredentialCipher(
      'Headless master key is not configured (set OPENPI_KEY_FILE or OPENPI_MASTER_KEY)'
    ),
  }
}
