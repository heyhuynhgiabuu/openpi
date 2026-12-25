import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AES_GCM_PREFIX,
  createAesGcmCredentialCipher,
  createUnavailableCredentialCipher,
  deriveKeyId,
} from '../daemon/credentialCipher'
import { rotateCredentialRows } from '../daemon/credentialRotation'
import {
  loadHeadlessCredentialCipher,
  parseMasterKeyMaterial,
  readMasterKeyFile,
} from '../daemon/keyFile'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'

const tempDirs: string[] = []
const openDbs: SqliteDatabase[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openpi-cipher-'))
  tempDirs.push(dir)
  return dir
}

function makeLegacyCipher(): {
  cipher: CredentialCipher
  decryptSpy: ReturnType<typeof vi.fn>
} {
  const decryptSpy = vi.fn(async (buf: Buffer) => {
    const text = buf.toString('utf8')
    if (!text.startsWith('legacy:')) throw new Error('legacy decrypt failed')
    return text.slice('legacy:'.length)
  })
  return {
    decryptSpy,
    cipher: {
      isAvailable: async () => true,
      encrypt: async (plaintext: string) => Buffer.from(`legacy:${plaintext}`, 'utf8'),
      decrypt: decryptSpy,
    },
  }
}

afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()?.close()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('createAesGcmCredentialCipher', () => {
  it('round-trips versioned envelopes and rejects tampered ciphertext or AAD/keyId', async () => {
    const key1 = randomBytes(32)
    const key2 = randomBytes(32)
    const cipher = createAesGcmCredentialCipher({
      active: { keyId: 'k1', key: key1 },
      previous: [{ keyId: 'k0', key: key2 }],
    })
    const enc = await cipher.encrypt('sk-secret-value')
    expect(enc.toString('utf8').startsWith(`${AES_GCM_PREFIX}k1:`)).toBe(true)
    expect(cipher.inspectEnvelope(enc)).toEqual({ format: 'aes-256-gcm', keyId: 'k1' })
    expect(await cipher.decrypt(enc)).toBe('sk-secret-value')

    // Swap keyId header without re-encrypting -> AAD mismatch / wrong key must fail.
    const swapped = Buffer.from(enc.toString('utf8').replace('aes-256-gcm:k1:', 'aes-256-gcm:k0:'))
    await expect(cipher.decrypt(swapped)).rejects.toThrow()

    // Tamper last ciphertext character -> auth tag verification must fail.
    const text = enc.toString('utf8')
    const flipped = text.slice(0, -1) + (text.endsWith('A') ? 'B' : 'A')
    await expect(cipher.decrypt(Buffer.from(flipped, 'utf8'))).rejects.toThrow()
  })

  it('never falls through to legacyFallback for blobs starting with aes-256-gcm:', async () => {
    const { cipher: legacy, decryptSpy } = makeLegacyCipher()
    const key = randomBytes(32)
    const cipher = createAesGcmCredentialCipher({
      active: { keyId: 'k2', key },
      legacyFallback: legacy,
    })

    // Valid legacy blob delegates.
    expect(await cipher.decrypt(Buffer.from('legacy:hello', 'utf8'))).toBe('hello')
    expect(decryptSpy).toHaveBeenCalledTimes(1)

    // Unknown keyId, malformed envelope, valid keyId with tampered tag, and non-canonical base64url MUST throw without calling legacyFallback.
    await expect(cipher.decrypt(Buffer.from('aes-256-gcm:broken', 'utf8'))).rejects.toThrow(
      /Malformed/
    )
    const validEnc = await cipher.encrypt('secret')
    const parts = validEnc.toString('utf8').split(':')
    parts[3] = `${parts[3].slice(0, -1)}${parts[3].endsWith('A') ? 'B' : 'A'}`
    await expect(cipher.decrypt(Buffer.from(parts.join(':'), 'utf8'))).rejects.toThrow()
    const nonCanonical = validEnc.toString('utf8').split(':')
    nonCanonical[2] = 'A'.repeat(17)
    await expect(cipher.decrypt(Buffer.from(nonCanonical.join(':'), 'utf8'))).rejects.toThrow(
      /non-canonical/
    )
    const otherCipher = createAesGcmCredentialCipher({
      active: { keyId: 'k1', key: randomBytes(32) },
    })
    const unknownEnc = await otherCipher.encrypt('x')
    await expect(cipher.decrypt(unknownEnc)).rejects.toThrow(/Unknown credential keyId/)
    expect(decryptSpy).toHaveBeenCalledTimes(1)
  })

  it('validates key length, keyId syntax, and deterministic deriveKeyId', () => {
    const key = randomBytes(32)
    expect(deriveKeyId(key)).toMatch(/^[0-9a-f]{8}$/)
    expect(deriveKeyId(key)).toBe(deriveKeyId(Buffer.from(key)))
    expect(() => deriveKeyId(Buffer.alloc(16))).toThrow(/32 bytes/)
    expect(() => createAesGcmCredentialCipher({ active: { keyId: 'bad:id', key } })).toThrow()
    expect(() =>
      createAesGcmCredentialCipher({
        active: { keyId: 'k1', key },
        previous: [{ keyId: 'k1', key: randomBytes(32) }],
      })
    ).toThrow(/Duplicate/)
  })
})

describe('keyFile & loadHeadlessCredentialCipher', () => {
  it('parses hex, canonical base64, canonical base64url, and raw 32-byte keys', () => {
    const raw = randomBytes(32)
    expect(parseMasterKeyMaterial(raw.toString('hex'))).toEqual(raw)
    expect(parseMasterKeyMaterial(`${raw.toString('base64')}\n`)).toEqual(raw)
    expect(parseMasterKeyMaterial(`${raw.toString('base64url')}\r\n`)).toEqual(raw)
    expect(parseMasterKeyMaterial(raw)).toEqual(raw)
    expect(() => parseMasterKeyMaterial('')).toThrow(/32 bytes/)
    expect(() => parseMasterKeyMaterial(`${'A'.repeat(42)}B=`)).toThrow(/32 bytes/)
    expect(() => parseMasterKeyMaterial(`${raw.toString('hex')}\n\n`)).toThrow(/32 bytes/)
    expect(() => parseMasterKeyMaterial('not-a-valid-key!')).toThrow(/32 bytes/)
    const invalidUtf8 = Buffer.alloc(32, 0xff)
    invalidUtf8[31] = 0x0a
    expect(parseMasterKeyMaterial(invalidUtf8)).toEqual(invalidUtf8)
  })

  it('rejects 0-byte, >128-byte, and directory key files', () => {
    const dir = makeTempDir()
    const emptyFile = path.join(dir, 'empty.key')
    writeFileSync(emptyFile, '', { mode: 0o600 })
    const bigFile = path.join(dir, 'big.key')
    writeFileSync(bigFile, 'a'.repeat(129), { mode: 0o600 })
    expect(() => readMasterKeyFile(emptyFile, { platform: 'linux' })).toThrow(/size/)
    expect(() => readMasterKeyFile(bigFile, { platform: 'linux' })).toThrow(/size/)
    expect(() => readMasterKeyFile(dir, { platform: 'linux' })).toThrow(/regular file/)
  })

  it('enforces 0600 permissions on POSIX, rejects symlinks, and skips mode check on win32', () => {
    const dir = makeTempDir()
    const key = randomBytes(32)
    const keyFile = path.join(dir, 'master.key')
    writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 })
    chmodSync(keyFile, 0o600)
    expect(readMasterKeyFile(keyFile, { platform: process.platform })).toEqual(key)

    if (process.platform !== 'win32') {
      chmodSync(keyFile, 0o644)
      expect(() => readMasterKeyFile(keyFile, { platform: 'linux' })).toThrow(/chmod 600/)
      expect(readMasterKeyFile(keyFile, { platform: 'win32' })).toEqual(key)

      const link = path.join(dir, 'link.key')
      symlinkSync(keyFile, link)
      expect(() => readMasterKeyFile(link, { platform: 'linux' })).toThrow(/symlink/)
    }
  })

  it('deletes COCA_MASTER_KEY and OPENPI_MASTER_KEY immediately even when malformed or shadowed by COCA_KEY_FILE', () => {
    const badEnv: NodeJS.ProcessEnv = { COCA_MASTER_KEY: 'malformed-secret' }
    expect(() => loadHeadlessCredentialCipher({ env: badEnv, platform: 'linux' })).toThrow()
    expect(badEnv.COCA_MASTER_KEY).toBeUndefined()

    const legacyEnv: NodeJS.ProcessEnv = { OPENPI_MASTER_KEY: randomBytes(32).toString('hex') }
    const legacyLoaded = loadHeadlessCredentialCipher({ env: legacyEnv, platform: 'linux' })
    expect(legacyLoaded.source).toBe('unavailable')
    expect(legacyEnv.OPENPI_MASTER_KEY).toBeUndefined()

    const dir = makeTempDir()
    const key = randomBytes(32)
    const keyFile = path.join(dir, 'master.key')
    writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 })
    chmodSync(keyFile, 0o600)
    const shadowedEnv: NodeJS.ProcessEnv = {
      COCA_KEY_FILE: keyFile,
      COCA_MASTER_KEY: randomBytes(32).toString('hex'),
      OPENPI_MASTER_KEY: randomBytes(32).toString('hex'),
    }
    const loaded = loadHeadlessCredentialCipher({ env: shadowedEnv, platform: process.platform })
    expect(loaded.source).toBe('key_file')
    expect(shadowedEnv.COCA_MASTER_KEY).toBeUndefined()
    expect(shadowedEnv.OPENPI_MASTER_KEY).toBeUndefined()

    const empty = loadHeadlessCredentialCipher({ env: {}, platform: 'linux' })
    expect(empty.source).toBe('unavailable')
  })

  it('loads from CREDENTIALS_DIRECTORY/coca-master-key when present', () => {
    const dir = makeTempDir()
    const key = randomBytes(32)
    const credPath = path.join(dir, 'coca-master-key')
    writeFileSync(credPath, key.toString('base64'), { mode: 0o600 })
    chmodSync(credPath, 0o600)
    const loaded = loadHeadlessCredentialCipher({
      env: { CREDENTIALS_DIRECTORY: dir },
      platform: process.platform,
    })
    expect(loaded.source).toBe('credentials_dir')
    expect(loaded.cipher.activeKeyId).toBe(deriveKeyId(key))
  })
})

describe('rotateCredentialRows', () => {
  it('rotates existing tables idempotently, skips missing lazy tables, and rolls back atomically on failure', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await db.exec(
      'CREATE TABLE provider_credentials (provider_id TEXT PRIMARY KEY, credential_type TEXT NOT NULL, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
    )
    await db.exec(
      'CREATE TABLE web_search_credentials (provider TEXT PRIMARY KEY, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
    )
    // Intentionally omit `mcp_oauth_state` to verify missing lazy tables are skipped.

    const k1 = randomBytes(32)
    const k2 = randomBytes(32)
    const c1 = createAesGcmCredentialCipher({ active: { keyId: 'k1', key: k1 } })
    const oldBlob = await c1.encrypt('{"type":"api_key","key":"sk-1"}')
    await db.run(
      'INSERT INTO provider_credentials (provider_id, credential_type, payload, updated_at) VALUES (?, ?, ?, ?)',
      'anthropic',
      'api_key',
      oldBlob,
      100
    )
    await db.run(
      'INSERT INTO web_search_credentials (provider, payload, updated_at) VALUES (?, ?, ?)',
      'brave',
      await c1.encrypt('brave-key'),
      100
    )

    const c2 = createAesGcmCredentialCipher({
      active: { keyId: 'k2', key: k2 },
      previous: [{ keyId: 'k1', key: k1 }],
    })
    const first = await rotateCredentialRows(db, c2)
    expect(first).toEqual({
      activeKeyId: 'k2',
      rotated: 2,
      skipped: 0,
      byTable: {
        provider_credentials: { rotated: 1, skipped: 0 },
        mcp_oauth_state: { rotated: 0, skipped: 0 },
        web_search_credentials: { rotated: 1, skipped: 0 },
      },
    })

    // Idempotent second run skips all already-current rows.
    const second = await rotateCredentialRows(db, c2)
    expect(second.rotated).toBe(0)
    expect(second.skipped).toBe(2)

    // Corrupted row matching activeKeyId must fail closed instead of being skipped.
    await db.run(
      'UPDATE web_search_credentials SET payload = ? WHERE provider = ?',
      Buffer.from('aes-256-gcm:k2:bad:bad:bad', 'utf8'),
      'brave'
    )
    await expect(rotateCredentialRows(db, c2)).rejects.toThrow(/Malformed/)

    // Unavailable cipher fails closed before touching rows.
    await expect(rotateCredentialRows(db, createUnavailableCredentialCipher())).rejects.toThrow(
      /unavailable/
    )

    // Rollback atomicity: corrupt row in second table rolls back rotation in first table.
    const k3 = randomBytes(32)
    await db.run(
      'UPDATE web_search_credentials SET payload = ? WHERE provider = ?',
      Buffer.from('aes-256-gcm:missing:bad', 'utf8'),
      'brave'
    )
    const c3 = createAesGcmCredentialCipher({
      active: { keyId: 'k3', key: k3 },
      previous: [{ keyId: 'k2', key: k2 }],
    })
    await expect(rotateCredentialRows(db, c3)).rejects.toThrow()
    const row = await db.get<{ payload: Uint8Array }>(
      'SELECT payload FROM provider_credentials WHERE provider_id = ?',
      'anthropic'
    )
    expect(row).toBeDefined()
    if (!row) return
    expect(c3.inspectEnvelope(Buffer.from(row.payload))).toEqual({
      format: 'aes-256-gcm',
      keyId: 'k2',
    })
  })
})
