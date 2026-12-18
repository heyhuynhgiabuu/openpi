import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import {
  executeAuthJsonImport,
  previewAuthJsonImport,
  ROTATING_OAUTH_WARNING,
} from '../electron/services/credentials/authImport'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
  type CredentialCipher,
} from '../electron/services/credentials/credentialStore'
import { SqliteModelsStore } from '../electron/services/credentials/modelsCacheStore'

const dirs: string[] = []
const dbs: SqliteDatabase[] = []

async function openTestDb(): Promise<SqliteDatabase> {
  const db = await openNodeSqliteDatabase(':memory:')
  dbs.push(db)
  return db
}

function makeTestCipher(options?: { available?: boolean }) {
  let available = options?.available ?? true
  let decryptCalls = 0
  let encryptCalls = 0
  const cipher: CredentialCipher = {
    isAvailable: async () => available,
    encrypt: async (plaintext: string) => {
      encryptCalls += 1
      return Buffer.from(Buffer.from(plaintext, 'utf8').map((byte) => byte ^ 0x5a))
    },
    decrypt: async (ciphertext: Buffer) => {
      decryptCalls += 1
      return Buffer.from(ciphertext.map((byte) => byte ^ 0x5a)).toString('utf8')
    },
  }
  return {
    cipher,
    setAvailable: (next: boolean) => {
      available = next
    },
    stats: () => ({ encryptCalls, decryptCalls }),
  }
}

afterEach(async () => {
  while (dbs.length > 0) await dbs.pop()?.close()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('SafeStorageCredentialStore', () => {
  it('encrypts credentials at rest, round-trips api_key/oauth, and lists without decrypting', async () => {
    const db = await openTestDb()
    const { cipher, stats } = makeTestCipher()
    const store = await SafeStorageCredentialStore.open(db, cipher)

    await store.modify('anthropic', async () => ({ type: 'api_key', key: 'sk-ant-secret' }))
    await store.modify('openai-codex', async () => ({
      type: 'oauth',
      access: 'acc-1',
      refresh: 'ref-1',
      expires: 999999,
    }))

    // Raw payload in SQLite must not contain plaintext secret.
    // SAFETY: `provider_credentials.payload` is a NOT NULL BLOB column.
    const rawRow = await db.get<{ payload: Uint8Array }>(
      'SELECT payload FROM provider_credentials WHERE provider_id = ?',
      'anthropic'
    )
    if (!rawRow) throw new Error('Expected stored credential row')
    expect(Buffer.from(rawRow.payload).toString('utf8')).not.toContain('sk-ant-secret')

    const beforeListDecrypts = stats().decryptCalls
    const listed = await store.list()
    expect(listed).toEqual([
      { providerId: 'anthropic', type: 'api_key' },
      { providerId: 'openai-codex', type: 'oauth' },
    ])
    expect(stats().decryptCalls).toBe(beforeListDecrypts)

    expect(await store.read('anthropic')).toEqual({ type: 'api_key', key: 'sk-ant-secret' })
    expect(await store.read('openai-codex')).toEqual({
      type: 'oauth',
      access: 'acc-1',
      refresh: 'ref-1',
      expires: 999999,
    })

    await store.delete('anthropic')
    expect(await store.read('anthropic')).toBeUndefined()
  })

  it('fails closed when OS encryption is unavailable and never writes plaintext', async () => {
    const db = await openTestDb()
    const unavailableCipher = createElectronSafeStorageCipher({
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from('nope'),
      decryptString: () => 'nope',
    })
    const store = await SafeStorageCredentialStore.open(db, unavailableCipher)

    await expect(
      store.modify('openai', async () => ({ type: 'api_key', key: 'sk-live' }))
    ).rejects.toThrow(/unavailable/)
    expect(await store.list()).toEqual([])
  })

  it('serializes concurrent modify and delete operations per provider', async () => {
    const db = await openTestDb()
    const { cipher } = makeTestCipher()
    const store = await SafeStorageCredentialStore.open(db, cipher)
    const order: string[] = []

    const first = store.modify('openai', async () => {
      order.push('first-start')
      await new Promise((resolve) => setTimeout(resolve, 25))
      order.push('first-end')
      return { type: 'api_key', key: 'v1' }
    })
    const second = store.modify('openai', async (current) => {
      order.push(`second-saw:${current?.type === 'api_key' ? current.key : 'none'}`)
      return { type: 'api_key', key: 'v2' }
    })
    const third = store.delete('openai')

    await Promise.all([first, second, third])
    expect(order).toEqual(['first-start', 'first-end', 'second-saw:v1'])
    expect(await store.read('openai')).toBeUndefined()
  })

  it('aborts while waiting on the per-provider lock and recovers after fn rejection', async () => {
    const db = await openTestDb()
    const { cipher, setAvailable } = makeTestCipher()
    const store = await SafeStorageCredentialStore.open(db, cipher)
    let release: (() => void) | undefined
    const blocker = new Promise<void>((resolve) => {
      release = resolve
    })
    const events: string[] = []

    const slowA = store.modify('anthropic', async () => {
      events.push('A-start')
      await blocker
      events.push('A-end')
      throw new Error('refresh failed')
    })
    const ac = new AbortController()
    const waitingB = store.delete('anthropic', { signal: ac.signal })
    ac.abort(new Error('cancelled'))
    await expect(waitingB).rejects.toThrow('cancelled')

    // Operation C starts after B aborted, while A is still running — C MUST wait for A.
    const afterC = store.modify('anthropic', async () => {
      events.push('C-start')
      return { type: 'api_key', key: 'ok' }
    })
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(events).toEqual(['A-start'])

    release?.()
    await expect(slowA).rejects.toThrow('refresh failed')
    await afterC
    expect(events).toEqual(['A-start', 'A-end', 'C-start'])

    setAvailable(false)
    await expect(store.read('anthropic')).rejects.toThrow(/unavailable/)
  })
})

describe('SqliteModelsStore', () => {
  it('round-trips non-empty catalogs, rejects corrupted model rows, and deletes entries', async () => {
    const db = await openTestDb()
    const store = await SqliteModelsStore.open(db)
    expect(await store.read('openrouter')).toBeUndefined()

    const sampleModel = {
      id: 'claude-test',
      name: 'Claude Test',
      api: 'anthropic-messages' as const,
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: true,
      input: ['text' as const],
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      contextWindow: 200_000,
      maxTokens: 8192,
    }
    await store.write('openrouter', {
      models: [sampleModel],
      etag: '"abc"',
      checkedAt: 123456,
    })
    expect(await store.read('openrouter')).toEqual({
      models: [sampleModel],
      etag: '"abc"',
      checkedAt: 123456,
    })

    // Corrupted model entry missing required fields must fail Zod validation -> undefined.
    await db.run(
      'UPDATE provider_model_catalogs SET payload = ? WHERE provider_id = ?',
      JSON.stringify({ models: [{}] }),
      'openrouter'
    )
    expect(await store.read('openrouter')).toBeUndefined()

    await store.delete('openrouter')
    expect(await store.read('openrouter')).toBeUndefined()
  })
})

describe('auth.json one-way importer', () => {
  it('previews and imports api_key/oauth credentials with rotating OAuth warning without modifying auth.json', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'openpi-auth-import-'))
    dirs.push(dir)
    const authPath = path.join(dir, 'auth.json')
    const rawContent = JSON.stringify(
      {
        anthropic: { type: 'api_key', key: 'sk-ant-1' },
        'openai-codex': { type: 'oauth', access: 'a1', refresh: 'r1', expires: 1234 },
        broken: { type: 'mystery' },
      },
      null,
      2
    )
    writeFileSync(authPath, rawContent, 'utf-8')

    const db = await openTestDb()
    const { cipher } = makeTestCipher()
    const store = await SafeStorageCredentialStore.open(db, cipher)
    await store.modify('anthropic', async () => ({ type: 'api_key', key: 'existing' }))

    const preview = await previewAuthJsonImport({ authPath, store })
    expect(preview.exists).toBe(true)
    expect(preview.warnings).toContain(ROTATING_OAUTH_WARNING)
    expect(preview.candidates).toEqual([
      { providerId: 'anthropic', type: 'api_key', status: 'already_stored', rotatingOAuth: false },
      { providerId: 'broken', type: 'unknown', status: 'invalid', rotatingOAuth: false },
      { providerId: 'openai-codex', type: 'oauth', status: 'importable', rotatingOAuth: true },
    ])

    const imported = await executeAuthJsonImport({ authPath, store })
    expect(imported.imported).toEqual(['openai-codex'])
    expect(imported.skipped).toEqual(['anthropic'])
    expect(imported.warnings).toContain(ROTATING_OAUTH_WARNING)
    expect(await store.read('anthropic')).toEqual({ type: 'api_key', key: 'existing' })
    expect(await store.read('openai-codex')).toEqual({
      type: 'oauth',
      access: 'a1',
      refresh: 'r1',
      expires: 1234,
    })
    // Source file must remain completely untouched.
    expect(readFileSync(authPath, 'utf-8')).toBe(rawContent)
  })

  it('never leaks raw secret excerpts when auth.json is malformed JSON', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'openpi-auth-bad-'))
    dirs.push(dir)
    const authPath = path.join(dir, 'auth.json')
    writeFileSync(authPath, '{"anthropic": {"key": sk-ant-super-secret-value}}', 'utf-8')

    const db = await openTestDb()
    const { cipher } = makeTestCipher()
    const store = await SafeStorageCredentialStore.open(db, cipher)

    const preview = await previewAuthJsonImport({ authPath, store })
    expect(preview.exists).toBe(true)
    expect(preview.candidates).toEqual([])
    expect(preview.warnings.join('\n')).not.toContain('sk-ant-super-secret-value')
  })
})
