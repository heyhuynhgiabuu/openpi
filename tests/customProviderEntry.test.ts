import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { customProviderEntry } from '../electron/pi/customProviderEntry'
import {
  type CredentialCipher,
  SafeStorageCredentialStore,
} from '../electron/services/credentials/credentialStore'
import { SqliteModelsStore } from '../electron/services/credentials/modelsCacheStore'
import { createOpenPiModels } from '../electron/services/credentials/modelsRuntime'
import type { CustomProvider } from '../src/lib/ipc'

const dirs: string[] = []
const dbs: SqliteDatabase[] = []

const testCipher: CredentialCipher = {
  isAvailable: async () => true,
  encrypt: async (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: async (ciphertext) => ciphertext.toString('utf8'),
}

afterEach(async () => {
  while (dbs.length > 0) await dbs.pop()?.close()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

/** Writes the entries the form would write, then lists the models the runtime offers. */
async function availableAfterSaving(providers: CustomProvider[]): Promise<string[]> {
  const dir = mkdtempSync(path.join(tmpdir(), 'openpi-custom-provider-'))
  dirs.push(dir)
  const modelsJsonPath = path.join(dir, 'models.json')
  const entries = Object.fromEntries(providers.map((p) => [p.id, customProviderEntry(p)]))
  writeFileSync(modelsJsonPath, JSON.stringify({ providers: entries }), 'utf-8')
  const db = await openNodeSqliteDatabase(':memory:')
  dbs.push(db)
  const runtime = createOpenPiModels({
    credentials: await SafeStorageCredentialStore.open(db, testCipher),
    modelsStore: await SqliteModelsStore.open(db),
    authContext: { env: async () => undefined, fileExists: async () => false },
    modelsJsonPath,
  })
  const available = await runtime.getAvailableModels()
  return available.map((m) => `${m.provider}/${m.id}`)
}

describe('customProviderEntry', () => {
  it('makes a provider saved with no key and no headers available (local Ollama)', async () => {
    const available = await availableAfterSaving([
      { id: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: [{ id: 'qwen2.5-coder:7b' }] },
    ])
    expect(available).toContain('ollama/qwen2.5-coder:7b')
  })

  it('keeps providers saved with a key or with headers available, and not marked keyless', async () => {
    const withKey: CustomProvider = {
      id: 'keyed',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      models: [{ id: 'm1' }],
    }
    const withHeaders: CustomProvider = {
      id: 'headed',
      baseUrl: 'https://proxy.example.com/v1',
      headers: { 'x-api-key': 'secret' },
      models: [{ id: 'm2' }],
    }
    expect(customProviderEntry(withKey).authHeader).toBeUndefined()
    expect(customProviderEntry(withHeaders).authHeader).toBeUndefined()
    const available = await availableAfterSaving([withKey, withHeaders])
    expect(available).toEqual(expect.arrayContaining(['keyed/m1', 'headed/m2']))
  })
})
