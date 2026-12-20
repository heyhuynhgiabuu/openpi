import { randomBytes } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { createAesGcmCredentialCipher } from '../daemon/credentialCipher'
import { rotateCredentialRows } from '../daemon/credentialRotation'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'

const openDbs: SqliteDatabase[] = []

afterEach(async () => {
  while (openDbs.length > 0) await openDbs.pop()?.close()
})

describe('rotateCredentialRows with legacyFallback and mcp_oauth_state', () => {
  it('migrates legacy blobs across provider_credentials, mcp_oauth_state, and web_search_credentials', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    openDbs.push(db)
    await db.exec(
      'CREATE TABLE provider_credentials (provider_id TEXT PRIMARY KEY, credential_type TEXT NOT NULL, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
    )
    await db.exec(
      'CREATE TABLE mcp_oauth_state (server_key TEXT PRIMARY KEY, server_url TEXT NOT NULL, has_tokens INTEGER NOT NULL DEFAULT 0, tokens_expire_at INTEGER, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
    )
    await db.exec(
      'CREATE TABLE web_search_credentials (provider TEXT PRIMARY KEY, payload BLOB NOT NULL, updated_at INTEGER NOT NULL)'
    )

    const legacy: CredentialCipher = {
      isAvailable: async () => true,
      encrypt: async (plaintext) => Buffer.from(`legacy:${plaintext}`, 'utf8'),
      decrypt: async (blob) => blob.toString('utf8').replace(/^legacy:/, ''),
    }
    await db.run(
      'INSERT INTO provider_credentials VALUES (?, ?, ?, ?)',
      'openai',
      'api_key',
      await legacy.encrypt('sk-openai'),
      10
    )
    await db.run(
      'INSERT INTO mcp_oauth_state VALUES (?, ?, ?, ?, ?, ?)',
      'https://mcp.example.com',
      'https://mcp.example.com',
      1,
      null,
      await legacy.encrypt('{"serverUrl":"https://mcp.example.com"}'),
      10
    )
    await db.run(
      'INSERT INTO web_search_credentials VALUES (?, ?, ?)',
      'tavily',
      await legacy.encrypt('tvly-key'),
      10
    )

    const target = createAesGcmCredentialCipher({
      active: { keyId: 'k-new', key: randomBytes(32) },
      legacyFallback: legacy,
    })
    const summary = await rotateCredentialRows(db, target)
    expect(summary).toEqual({
      activeKeyId: 'k-new',
      rotated: 3,
      skipped: 0,
      byTable: {
        provider_credentials: { rotated: 1, skipped: 0 },
        mcp_oauth_state: { rotated: 1, skipped: 0 },
        web_search_credentials: { rotated: 1, skipped: 0 },
      },
    })
    const mcpRow = await db.get<{ payload: Uint8Array }>(
      'SELECT payload FROM mcp_oauth_state WHERE server_key = ?',
      'https://mcp.example.com'
    )
    expect(mcpRow).toBeDefined()
    if (!mcpRow) return
    expect(await target.decrypt(Buffer.from(mcpRow.payload))).toBe(
      '{"serverUrl":"https://mcp.example.com"}'
    )
  })
})
