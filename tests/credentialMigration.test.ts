import { randomBytes } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAesGcmCredentialCipher } from '../daemon/credentialCipher'
import {
  countLegacyCredentialRows,
  migrateLegacySafeStorageCredentials,
} from '../daemon/credentialMigration'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'

const openDbs: SqliteDatabase[] = []

afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()?.close()
})

async function createEncryptedTables(db: SqliteDatabase): Promise<void> {
  await db.exec(
    'CREATE TABLE provider_credentials (provider_id TEXT PRIMARY KEY, credential_type TEXT NOT NULL, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
  )
  await db.exec(
    'CREATE TABLE mcp_oauth_state (server_key TEXT PRIMARY KEY, server_url TEXT NOT NULL, has_tokens INTEGER NOT NULL DEFAULT 0, tokens_expire_at INTEGER, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
  )
  await db.exec(
    'CREATE TABLE web_search_credentials (provider TEXT PRIMARY KEY, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
  )
}

function makeLegacyCipher(opts?: { available?: boolean; failOn?: string }): CredentialCipher {
  return {
    isAvailable: async () => opts?.available ?? true,
    encrypt: async (plaintext) => Buffer.from(`legacy:${plaintext}`, 'utf8'),
    decrypt: async (blob) => {
      const text = blob.toString('utf8')
      if (opts?.failOn && text.includes(opts.failOn)) throw new Error('legacy decrypt failed')
      return text.replace(/^legacy:/, '')
    },
  }
}

describe('daemon/credentialMigration', () => {
  it('counts legacy rows across present tables without decrypting and skips missing tables', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await db.exec(
      'CREATE TABLE provider_credentials (provider_id TEXT PRIMARY KEY, credential_type TEXT NOT NULL, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
    )
    const aesCipher = createAesGcmCredentialCipher({
      active: { keyId: 'k-1', key: randomBytes(32) },
    })
    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'openai',
      'api_key',
      Buffer.from('legacy:sk-openai', 'utf8'),
      1
    )
    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'anthropic',
      'api_key',
      await aesCipher.encrypt('sk-ant'),
      1
    )

    expect(await countLegacyCredentialRows(db)).toEqual({
      total: 1,
      byTable: {
        provider_credentials: 1,
        mcp_oauth_state: 0,
        web_search_credentials: 0,
      },
    })
  })

  it('fails closed when legacy safeStorage cipher is unavailable', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await createEncryptedTables(db)
    const decryptSpy = vi.fn(async () => 'unused')
    const unavailable: CredentialCipher = {
      isAvailable: async () => false,
      encrypt: async (p) => Buffer.from(p),
      decrypt: decryptSpy,
    }
    await expect(
      migrateLegacySafeStorageCredentials(db, {
        legacyCipher: unavailable,
        targetActive: { keyId: 'k-target', key: randomBytes(32) },
      })
    ).rejects.toThrow(/unavailable/)
    expect(decryptSpy).not.toHaveBeenCalled()
  })

  it('migrates all 3 tables atomically, skips AES-GCM rows, and is idempotent on rerun', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await createEncryptedTables(db)

    const targetActive = { keyId: 'k-new', key: randomBytes(32) }
    const aesCipher = createAesGcmCredentialCipher({ active: targetActive })
    const legacyCipher = makeLegacyCipher()

    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'openai',
      'api_key',
      await legacyCipher.encrypt('sk-openai'),
      10
    )
    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'anthropic',
      'api_key',
      await aesCipher.encrypt('sk-existing'),
      10
    )
    await db.run(
      'INSERT INTO mcp_oauth_state VALUES (?, ?, ?, ?, ?, ?)',
      'https://mcp.example',
      'https://mcp.example',
      1,
      null,
      await legacyCipher.encrypt('{"token":"abc"}'),
      10
    )
    await db.run(
      'INSERT INTO web_search_credentials VALUES (?, ?, ?)',
      'tavily',
      await legacyCipher.encrypt('tvly-123'),
      10
    )

    const first = await migrateLegacySafeStorageCredentials(db, {
      legacyCipher,
      targetActive,
    })
    expect(first).toEqual({
      activeKeyId: 'k-new',
      rotated: 3,
      skipped: 1,
      byTable: {
        provider_credentials: { rotated: 1, skipped: 1 },
        mcp_oauth_state: { rotated: 1, skipped: 0 },
        web_search_credentials: { rotated: 1, skipped: 0 },
      },
    })
    expect((await countLegacyCredentialRows(db)).total).toBe(0)

    const second = await migrateLegacySafeStorageCredentials(db, {
      legacyCipher,
      targetActive,
    })
    expect(second.rotated).toBe(0)
    expect(second.skipped).toBe(4)

    const row = await db.get<{ payload: Uint8Array }>(
      'SELECT payload FROM web_search_credentials WHERE provider = ?',
      'tavily'
    )
    expect(row).toBeDefined()
    if (!row) return
    expect(await aesCipher.decrypt(Buffer.from(row.payload))).toBe('tvly-123')
  })

  it('rolls back all rows if decrypting any legacy row fails', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await createEncryptedTables(db)

    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'good',
      'api_key',
      Buffer.from('legacy:ok-key', 'utf8'),
      10
    )
    await db.run(
      'INSERT INTO web_search_credentials VALUES (?, ?, ?)',
      'bad',
      Buffer.from('legacy:poison', 'utf8'),
      10
    )

    await expect(
      migrateLegacySafeStorageCredentials(db, {
        legacyCipher: makeLegacyCipher({ failOn: 'poison' }),
        targetActive: { keyId: 'k-new', key: randomBytes(32) },
      })
    ).rejects.toThrow(/legacy decrypt failed/)

    expect((await countLegacyCredentialRows(db)).total).toBe(2)
  })

  it('forwards previousKeys, never falls back on malformed aes-256-gcm prefix, and rejects non-BLOB rows', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await createEncryptedTables(db)

    const oldEntry = { keyId: 'k-old', key: randomBytes(32) }
    const newEntry = { keyId: 'k-new', key: randomBytes(32) }
    const oldCipher = createAesGcmCredentialCipher({ active: oldEntry })
    const newCipher = createAesGcmCredentialCipher({ active: newEntry })
    const legacySpy = vi.fn(async (blob: Buffer) => blob.toString('utf8').replace(/^legacy:/, ''))
    const legacyCipher: CredentialCipher = {
      isAvailable: async () => true,
      encrypt: async (p) => Buffer.from(`legacy:${p}`, 'utf8'),
      decrypt: legacySpy,
    }

    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'old-aes',
      'api_key',
      await oldCipher.encrypt('sk-old'),
      10
    )
    await db.run(
      'INSERT INTO web_search_credentials VALUES (?, ?, ?)',
      'legacy-one',
      Buffer.from('legacy:tvly', 'utf8'),
      10
    )
    const rotated = await migrateLegacySafeStorageCredentials(db, {
      legacyCipher,
      targetActive: newEntry,
      previousKeys: [oldEntry],
    })
    expect(rotated.rotated).toBe(2)
    const migrated = await db.get<{ payload: Uint8Array }>(
      'SELECT payload FROM provider_credentials WHERE provider_id = ?',
      'old-aes'
    )
    expect(migrated && (await newCipher.decrypt(Buffer.from(migrated.payload)))).toBe('sk-old')

    legacySpy.mockClear()
    await db.run(
      'INSERT INTO mcp_oauth_state VALUES (?, ?, ?, ?, ?, ?)',
      'corrupt-prefix',
      'https://bad.example',
      0,
      null,
      Buffer.from('aes-256-gcm:bad', 'utf8'),
      10
    )
    await expect(
      migrateLegacySafeStorageCredentials(db, { legacyCipher, targetActive: newEntry })
    ).rejects.toThrow(/Malformed/)
    expect(legacySpy).not.toHaveBeenCalled()

    await db.run(
      'INSERT INTO web_search_credentials VALUES (?, ?, ?)',
      'bad-type',
      'not-a-blob',
      10
    )
    await expect(countLegacyCredentialRows(db)).rejects.toThrow(/Invalid credential row/)
  })
})
