import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { ROTATING_OAUTH_WARNING } from '../electron/services/credentials/authImport'
import { SafeStorageCredentialStore } from '../electron/services/credentials/credentialStore'
import {
  markProviderDisconnected,
  readDisconnectedProviders,
  syncMissingApiKeysFromAuthJson,
  unmarkProviderDisconnected,
} from '../electron/session/durableAuthSync'
import {
  JSONL_MIGRATION_PREF_KEY,
  migrateAuthJsonOnce,
  migrateJsonlSessionsOnce,
} from '../electron/session/durableMigration'
import { SessionIndexStore } from '../electron/session/sessionIndex'

describe('durableMigration (Slice 3.3)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('imports JSONL v3 sessions once idempotently, preserves originals, and skips corrupt files', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mig-jsonl-'))
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mig-ws-'))
    dirs.push(tmp, ws)

    const sessionsDir = path.join(tmp, 'sessions', 'proj')
    fs.mkdirSync(sessionsDir, { recursive: true })
    const validPath = path.join(sessionsDir, 'valid.jsonl')
    const corruptPath = path.join(sessionsDir, 'corrupt.jsonl')

    const validContent = [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'sess-valid',
        timestamp: '2026-01-01T00:00:00Z',
        cwd: ws,
      }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-01-01T00:00:01Z',
        message: { role: 'user', content: 'hello from v3' },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-01-01T00:00:02Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'hi back' }] },
      }),
    ].join('\n')
    fs.writeFileSync(validPath, validContent, 'utf-8')
    fs.writeFileSync(corruptPath, '{not valid json\n', 'utf-8')

    const sessionIndex = await SessionIndexStore.openPath(':memory:')
    const faux = fauxProvider()
    const models = createModels()
    models.setProvider(faux.provider)
    const model = models.getModels()[0]
    expect(model).toBeDefined()
    if (!model) return
    const defaultModel = { provider: model.provider, modelId: model.id }
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      tools: false,
      codemode: false,
      subagents: false,
      useLocalDaemon: false,
    })

    try {
      const first = await migrateJsonlSessionsOnce({
        agentDir: tmp,
        sessionIndex,
        multiHarness: harness,
        defaultModel,
      })
      expect(first.alreadyDone).toBe(false)
      expect(first.imported).toBe(1)
      expect(first.skipped).toBe(1)
      // Originals must remain completely untouched.
      expect(fs.readFileSync(validPath, 'utf-8')).toBe(validContent)
      expect(await sessionIndex.findDurableSessionByJsonl(validPath)).not.toBeNull()
      expect(sessionIndex.getPref(JSONL_MIGRATION_PREF_KEY)).toBe('done')

      // Second run is a no-op via pref.
      const second = await migrateJsonlSessionsOnce({
        agentDir: tmp,
        sessionIndex,
        multiHarness: harness,
        defaultModel,
      })
      expect(second.alreadyDone).toBe(true)
      expect(second.imported).toBe(0)

      // Even if the pref were cleared (simulating crash recovery), findDurableSessionByJsonl prevents duplicates.
      await sessionIndex.setPref(JSONL_MIGRATION_PREF_KEY, '')
      const recovery = await migrateJsonlSessionsOnce({
        agentDir: tmp,
        sessionIndex,
        multiHarness: harness,
        defaultModel,
      })
      expect(recovery.imported).toBe(0)
      expect(recovery.skipped).toBe(2)
    } finally {
      await harness.close()
      await sessionIndex.close()
    }
  })

  it('imports auth.json one-way, surfaces ROTATING_OAUTH_WARNING, and fails closed when safeStorage is unavailable', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mig-auth-'))
    dirs.push(tmp)

    const authPath = path.join(tmp, 'auth.json')
    const authJson = JSON.stringify({
      anthropic: { type: 'api_key', key: 'sk-test-123' },
      'github-copilot': { type: 'oauth', refresh: 'r1', access: 'a1', expires: 9999999999 },
    })
    fs.writeFileSync(authPath, authJson, 'utf-8')

    const sessionIndex = await SessionIndexStore.openPath(':memory:')
    const cipher = {
      isAvailable: async () => true,
      encrypt: async (text: string) => Buffer.from(text, 'utf-8'),
      decrypt: async (buf: Buffer) => buf.toString('utf-8'),
    }
    const store = await SafeStorageCredentialStore.open(sessionIndex.database, cipher)

    try {
      // Fail closed when OS encryption is unavailable — do not mark done.
      const blocked = await migrateAuthJsonOnce({
        agentDir: tmp,
        sessionIndex,
        credentialStore: store,
        safeStorageAvailable: false,
      })
      expect(blocked.alreadyDone).toBe(false)
      expect(blocked.imported).toEqual([])
      expect(blocked.warnings.length).toBeGreaterThan(0)

      // When safeStorage is available, import succeeds and surfaces ROTATING_OAUTH_WARNING.
      const emittedWarnings: string[] = []
      const ok = await migrateAuthJsonOnce({
        agentDir: tmp,
        sessionIndex,
        credentialStore: store,
        safeStorageAvailable: true,
        emitWarning: (w) => emittedWarnings.push(w),
      })
      expect(ok.alreadyDone).toBe(false)
      expect(ok.imported).toEqual(['anthropic', 'github-copilot'])
      expect(emittedWarnings).toContain(ROTATING_OAUTH_WARNING)
      // auth.json is preserved untouched.
      expect(fs.readFileSync(authPath, 'utf-8')).toBe(authJson)

      // Second call is a no-op.
      const again = await migrateAuthJsonOnce({
        agentDir: tmp,
        sessionIndex,
        credentialStore: store,
        safeStorageAvailable: true,
      })
      expect(again.alreadyDone).toBe(true)

      // Later additions to auth.json: syncMissingApiKeysFromAuthJson imports missing api_key
      // entries (including ones with extra metadata fields) without overwriting stored entries
      // or auto-importing rotating OAuth tokens.
      fs.writeFileSync(
        authPath,
        JSON.stringify({
          anthropic: { type: 'api_key', key: 'sk-ant-should-not-overwrite' },
          openai: { type: 'api_key', key: 'sk-openai-new', updatedAt: 1700000000 },
          'openai-codex': {
            type: 'oauth',
            refresh: 'ref-new',
            access: 'acc-new',
            expires: Date.now() + 60_000,
          },
        }),
        'utf-8'
      )
      const synced = await syncMissingApiKeysFromAuthJson({
        agentDir: tmp,
        credentialStore: store,
        safeStorageAvailable: true,
      })
      expect(synced.imported).toEqual(['openai'])
      const storedOpenAi = await store.read('openai')
      expect(storedOpenAi).toEqual({ type: 'api_key', key: 'sk-openai-new' })
      expect(await store.read('openai-codex')).toBeUndefined()

      // Disconnected providers stay excluded from automatic sync until unmarked.
      await store.delete('openai')
      await markProviderDisconnected(sessionIndex, 'openai')
      const skippedDisconnected = await syncMissingApiKeysFromAuthJson({
        agentDir: tmp,
        credentialStore: store,
        safeStorageAvailable: true,
        excludedProviderIds: readDisconnectedProviders(sessionIndex),
      })
      expect(skippedDisconnected.imported).toEqual([])
      expect(await store.read('openai')).toBeUndefined()

      await unmarkProviderDisconnected(sessionIndex, 'openai')
      const reimported = await syncMissingApiKeysFromAuthJson({
        agentDir: tmp,
        credentialStore: store,
        safeStorageAvailable: true,
        excludedProviderIds: readDisconnectedProviders(sessionIndex),
      })
      expect(reimported.imported).toEqual(['openai'])
    } finally {
      await sessionIndex.close()
    }
  })
})
