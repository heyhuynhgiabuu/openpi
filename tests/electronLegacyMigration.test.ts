import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createAesGcmCredentialCipher,
  deriveKeyId,
  isAesGcmEnvelope,
} from '../daemon/credentialCipher'
import { readMasterKeyFile } from '../daemon/keyFile'
import { acquireDaemonLock } from '../daemon/lock'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { runLegacyCredentialMigration } from '../electron/services/credentials/runLegacyMigration'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function makeFakeLegacyCipher(available = true): CredentialCipher {
  const prefix = Buffer.from('legacy-ss:', 'utf8')
  return {
    isAvailable: async () => available,
    encrypt: async (plaintext) => Buffer.concat([prefix, Buffer.from(plaintext, 'utf8')]),
    decrypt: async (ciphertext) => {
      if (!ciphertext.subarray(0, prefix.length).equals(prefix)) {
        throw new Error('Not a legacy blob')
      }
      return ciphertext.subarray(prefix.length).toString('utf8')
    },
  }
}

function writeKeyFile(dir: string, mode = 0o600): { keyPath: string; key: Buffer } {
  const key = crypto.randomBytes(32)
  const keyPath = path.join(dir, 'master.key')
  fs.writeFileSync(keyPath, `${key.toString('hex')}\n`, { mode })
  return { keyPath, key }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('runLegacyCredentialMigration', () => {
  it('fails closed when keyfile is world-readable, safeStorage is unavailable, or DB is missing', async () => {
    const userDataDir = makeTempDir('openpi-mig-fail-')
    const { keyPath } = writeKeyFile(userDataDir, 0o600)
    const dbPath = path.join(userDataDir, 'openpi.sqlite')

    if (process.platform !== 'win32') {
      const badKeyPath = path.join(userDataDir, 'bad.key')
      fs.writeFileSync(badKeyPath, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o644 })
      await expect(
        runLegacyCredentialMigration({
          userDataDir,
          keyFilePath: badKeyPath,
          appVersion: '0.11.1',
          legacyCipher: makeFakeLegacyCipher(true),
        })
      ).rejects.toThrow(/600/)
    }

    await expect(
      runLegacyCredentialMigration({
        userDataDir,
        keyFilePath: keyPath,
        appVersion: '0.11.1',
        legacyCipher: makeFakeLegacyCipher(false),
      })
    ).rejects.toThrow(/unavailable/i)

    await expect(
      runLegacyCredentialMigration({
        userDataDir,
        keyFilePath: keyPath,
        appVersion: '0.11.1',
        legacyCipher: makeFakeLegacyCipher(true),
      })
    ).rejects.toThrow(/not found/i)
    // Must never create openpi.sqlite when absent.
    expect(fs.existsSync(dbPath)).toBe(false)
  })

  it('migrates all 3 encrypted tables atomically, is idempotent, and leaks zero secret values', async () => {
    const userDataDir = makeTempDir('openpi-mig-ok-')
    const { keyPath, key } = writeKeyFile(userDataDir, 0o600)
    const dbPath = path.join(userDataDir, 'openpi.sqlite')
    const legacy = makeFakeLegacyCipher(true)
    const secrets = {
      provider: 'sk-ant-super-secret-value-1',
      mcp: '{"accessToken":"mcp-secret-value-2"}',
      search: 'tvly-search-secret-value-3',
    }

    const db = await openNodeSqliteDatabase(dbPath)
    await db.exec(`
      CREATE TABLE provider_credentials (provider_id TEXT PRIMARY KEY, payload BLOB NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE mcp_oauth_state (server_key TEXT PRIMARY KEY, payload BLOB NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE web_search_credentials (provider TEXT PRIMARY KEY, payload BLOB NOT NULL, updated_at INTEGER NOT NULL);
    `)
    const nowMs = Date.now()
    await db.run(
      'INSERT INTO provider_credentials (provider_id, payload, updated_at) VALUES (?, ?, ?)',
      'anthropic',
      await legacy.encrypt(secrets.provider),
      nowMs
    )
    await db.run(
      'INSERT INTO mcp_oauth_state (server_key, payload, updated_at) VALUES (?, ?, ?)',
      'linear',
      await legacy.encrypt(secrets.mcp),
      nowMs
    )
    await db.run(
      'INSERT INTO web_search_credentials (provider, payload, updated_at) VALUES (?, ?, ?)',
      'tavily',
      await legacy.encrypt(secrets.search),
      nowMs
    )
    await db.close()

    const first = await runLegacyCredentialMigration({
      userDataDir,
      keyFilePath: keyPath,
      appVersion: '0.11.1',
      legacyCipher: legacy,
    })
    const serialized = JSON.stringify(first)
    expect(serialized).not.toContain(secrets.provider)
    expect(serialized).not.toContain(secrets.mcp)
    expect(serialized).not.toContain(secrets.search)
    expect(first.activeKeyId).toBe(deriveKeyId(key))
    expect(first.rotated).toBe(3)
    expect(first.skipped).toBe(0)
    expect(first.byTable).toEqual({
      provider_credentials: { rotated: 1, skipped: 0 },
      mcp_oauth_state: { rotated: 1, skipped: 0 },
      web_search_credentials: { rotated: 1, skipped: 0 },
    })

    // Re-running is idempotent (0 rotated, 3 skipped).
    const second = await runLegacyCredentialMigration({
      userDataDir,
      keyFilePath: keyPath,
      appVersion: '0.11.1',
      legacyCipher: legacy,
    })
    expect(second.rotated).toBe(0)
    expect(second.skipped).toBe(3)

    // Verify all 3 migrated rows carry aes-256-gcm envelopes and decrypt under target keyfile only.
    const targetCipher = createAesGcmCredentialCipher({
      active: { keyId: deriveKeyId(readMasterKeyFile(keyPath)), key: readMasterKeyFile(keyPath) },
    })
    const verifyDb = await openNodeSqliteDatabase(dbPath)
    try {
      const pRow = await verifyDb.get<{ payload: Uint8Array }>(
        'SELECT payload FROM provider_credentials WHERE provider_id = ?',
        'anthropic'
      )
      const mRow = await verifyDb.get<{ payload: Uint8Array }>(
        'SELECT payload FROM mcp_oauth_state WHERE server_key = ?',
        'linear'
      )
      const wRow = await verifyDb.get<{ payload: Uint8Array }>(
        'SELECT payload FROM web_search_credentials WHERE provider = ?',
        'tavily'
      )
      for (const row of [pRow, mRow, wRow]) {
        expect(row).toBeDefined()
        expect(isAesGcmEnvelope(Buffer.from(row?.payload ?? []))).toBe(true)
      }
      expect(await targetCipher.decrypt(Buffer.from(pRow?.payload ?? []))).toBe(secrets.provider)
      expect(await targetCipher.decrypt(Buffer.from(mRow?.payload ?? []))).toBe(secrets.mcp)
      expect(await targetCipher.decrypt(Buffer.from(wRow?.payload ?? []))).toBe(secrets.search)
    } finally {
      await verifyDb.close()
    }
  })

  it('refuses migration when daemon.lock is held or openpi.sqlite fails quick_check', async () => {
    const userDataDir = makeTempDir('openpi-mig-lock-')
    const { keyPath } = writeKeyFile(userDataDir, 0o600)
    const dbPath = path.join(userDataDir, 'openpi.sqlite')
    const legacy = makeFakeLegacyCipher(true)

    fs.writeFileSync(dbPath, 'not a valid sqlite database file')
    await expect(
      runLegacyCredentialMigration({
        userDataDir,
        keyFilePath: keyPath,
        appVersion: '0.11.1',
        legacyCipher: legacy,
      })
    ).rejects.toThrow(/integrity|file is not a database/i)

    const lock = acquireDaemonLock(userDataDir, { version: '0.11.1' })
    try {
      await expect(
        runLegacyCredentialMigration({
          userDataDir,
          keyFilePath: keyPath,
          appVersion: '0.11.1',
          legacyCipher: legacy,
        })
      ).rejects.toThrow(/lock|running|already/i)
    } finally {
      lock.release()
    }
  })
})
