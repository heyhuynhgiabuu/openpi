import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SafeStorageCredentialStore,
  type CredentialCipher,
} from '../electron/services/credentials/credentialStore'
import { SqliteModelsStore } from '../electron/services/credentials/modelsCacheStore'
import { createOpenPiModels } from '../electron/services/credentials/modelsRuntime'

const nodeRequire = createRequire(import.meta.url)
// SAFETY: Node >= 22.13 ships `node:sqlite` with `DatabaseSync`; `createRequire` avoids Vite 8
// failing on static `import 'node:sqlite'` under Node 22 CI where it is absent from `builtinModules`.
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: typeof NodeDatabaseSync
}

const dirs: string[] = []
const dbs: NodeDatabaseSync[] = []

const testCipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: (ciphertext) => ciphertext.toString('utf8'),
}

afterEach(() => {
  while (dbs.length > 0) dbs.pop()?.close()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('createOpenPiModels', () => {
  it('combines builtinModels + SafeStorageCredentialStore + custom models.json overlay', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'openpi-models-rt-'))
    dirs.push(dir)
    const modelsJsonPath = path.join(dir, 'models.json')
    writeFileSync(
      modelsJsonPath,
      JSON.stringify({
        providers: {
          'local-llm': {
            baseUrl: 'http://127.0.0.1:8080/v1',
            api: 'openai-completions',
            authHeader: false,
            models: [{ id: 'local-1', name: 'Local 1' }],
          },
        },
      }),
      'utf-8'
    )

    const db = new DatabaseSync(':memory:')
    dbs.push(db)
    const credentials = new SafeStorageCredentialStore(db, testCipher)
    const modelsStore = new SqliteModelsStore(db)
    const runtime = createOpenPiModels({
      credentials,
      modelsStore,
      authContext: { env: async () => undefined, fileExists: async () => false },
      modelsJsonPath,
    })

    // Built-in anthropic + custom local-llm are both registered.
    expect(runtime.models.getProvider('anthropic')).toBeDefined()
    expect(runtime.models.getProvider('local-llm')).toBeDefined()

    // Before storing an Anthropic key, only keyless local-llm is available.
    const initialAvailable = await runtime.getAvailableModels()
    expect(initialAvailable.map((m) => `${m.provider}/${m.id}`)).toContain('local-llm/local-1')
    expect(initialAvailable.some((m) => m.provider === 'anthropic')).toBe(false)

    // Store Anthropic API key via SafeStorageCredentialStore and verify status + default selection.
    await runtime.setApiKey('anthropic', 'sk-ant-test-key')
    const statuses = await runtime.getProviderStatuses()
    const anthropicStatus = statuses.find((s) => s.id === 'anthropic')
    expect(anthropicStatus?.configured).toBe(true)
    expect(anthropicStatus?.credentialType).toBe('api_key')

    const anthropicModel = runtime.models.getModels('anthropic')[0]
    expect(anthropicModel).toBeDefined()
    const chosenDefault = await runtime.chooseModel({
      getDefaultProvider: () => 'anthropic',
      getDefaultModel: () => anthropicModel?.id,
    })
    expect(chosenDefault).toEqual({
      provider: 'anthropic',
      modelId: anthropicModel?.id,
      fallback: false,
    })

    // Logout removes Anthropic credentials -> falls back to local-llm.
    await runtime.logout('anthropic')
    const chosenFallback = await runtime.chooseModel({
      getDefaultProvider: () => 'anthropic',
      getDefaultModel: () => anthropicModel?.id,
    })
    expect(chosenFallback).toEqual({
      provider: 'local-llm',
      modelId: 'local-1',
      fallback: true,
    })

    // Empty API key is rejected.
    await expect(runtime.setApiKey('anthropic', '   ')).rejects.toThrow(/cannot be empty/)

    // Reloading after replacing a built-in provider and then removing it restores the original built-in.
    const originalAnthropicModels = runtime.models.getModels('anthropic').length
    writeFileSync(
      modelsJsonPath,
      JSON.stringify({
        providers: {
          anthropic: {
            baseUrl: 'https://custom-ant.example.com',
            api: 'anthropic-messages',
            models: [{ id: 'custom-claude' }],
          },
        },
      }),
      'utf-8'
    )
    runtime.reloadCustomProviders()
    expect(runtime.models.getProvider('local-llm')).toBeUndefined()
    expect(runtime.models.getModels('anthropic').map((m) => m.id)).toEqual(['custom-claude'])

    writeFileSync(modelsJsonPath, JSON.stringify({ providers: {} }), 'utf-8')
    runtime.reloadCustomProviders()
    expect(runtime.models.getModels('anthropic').length).toBe(originalAnthropicModels)
  })
})
