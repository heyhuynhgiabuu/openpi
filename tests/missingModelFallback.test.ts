import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { projectLiveAgentModel } from '../electron/pi/durable/viewOrchestratorProjection'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import {
  buildAttachedConversationState,
  type AttachModelsRuntime,
  type AttachSessionIndex,
} from '../electron/session/durableMainAttach'
import { dispatchInputCommand } from '../electron/session/durableMainInput'

const dirs: string[] = []

function makeTempDirs() {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-missing-model-'))
  dirs.push(root)
  const cwd = path.join(root, 'ws')
  const agentDir = path.join(root, 'agent')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(agentDir, { recursive: true })
  return { cwd, agentDir }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function stubSessionIndex(): AttachSessionIndex {
  const database: SqliteDatabase = {
    get: async () => undefined,
    all: async () => [],
    run: async () => undefined,
    runCounted: async () => 0,
    exec: async () => undefined,
    transaction: async (cb) => cb(database),
    close: async () => undefined,
  }
  return { getSessionTitle: () => null, database }
}

describe('missing-model fallback on resume (read-only open + lazy commit)', () => {
  it('keeps AgentDoc.model intact on read-only open, resolves fallback + clamped thinking, and commits lazily on submit', async () => {
    const { cwd, agentDir } = makeTempDirs()
    const models1 = createModels()
    const faux1 = fauxProvider({
      provider: 'faux',
      models: [{ id: 'retired-model', name: 'Retired Model', reasoning: true }],
    })
    models1.setProvider(faux1.provider)

    const storage = new MemoryStorage()
    const h1 = await openMultiDurableHarness({
      storage,
      models: models1,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })
    const created = await h1.createConversation({
      cwd,
      model: { provider: 'faux', modelId: 'retired-model' },
      thinkingLevel: 'high',
    })
    const convId = created.conversationId
    // Enable Orchestrator on the retired provider to prove lazy commit disables it before prompt().
    await h1.setOrchestrator(convId, {
      enabled: true,
      planner: { provider: 'faux', modelId: 'retired-model', thinkingLevel: 'high' },
      executor: { provider: 'faux', modelId: 'retired-model', thinkingLevel: 'medium' },
    })
    // Simulate a restart/reload where `retired-model` was removed and only `fresh-model` exists.
    const models2 = createModels()
    const faux2 = fauxProvider({
      provider: 'faux',
      models: [{ id: 'fresh-model', name: 'Fresh Model', reasoning: false }],
    })
    models2.setProvider(faux2.provider)
    faux2.setResponses([() => fauxAssistantMessage([fauxText('Fallback reply ok')])])

    // Reopen harness on the same live storage using models2? MemoryStorage closes on h1.close(),
    // so test buildAttachedConversationState + dispatchInputCommand directly with runtime2 over h1.
    const runtime2: AttachModelsRuntime = {
      models: models2,
      chooseModel: async () => ({
        provider: 'faux',
        modelId: 'fresh-model',
        fallback: true,
      }),
    }

    try {
      const { ready, nextActive } = await buildAttachedConversationState(
        {
          conversationId: convId,
          rootConversationId: convId,
          cwd,
          sessionId: 'sess-1',
          startedAt: new Date().toISOString(),
        },
        h1,
        runtime2,
        stubSessionIndex(),
        () => agentDir
      )

      // 1. Read-only open MUST NOT mutate persisted AgentDoc.model.
      expect((await h1.agentState(convId)).model).toEqual({
        provider: 'faux',
        modelId: 'retired-model',
      })
      // 2. Ready/active reflect fallback model + clamped thinkingLevel ('off' for non-reasoning) + notice.
      expect(ready.model).toMatchObject({
        provider: 'faux',
        id: 'fresh-model',
        name: 'Fresh Model',
      })
      expect(ready.thinkingLevel).toBe('off')
      expect(ready.notice).toContain('faux/retired-model')
      expect(ready.notice).toContain('Fresh Model')
      expect(nextActive.thinkingLevels).toEqual(['off'])

      // 3. projectLiveAgentModel yields to fallback when models registry lacks pi.agent's model.
      const projected = projectLiveAgentModel(
        {
          'pi.agent': {
            model: { provider: 'faux', modelId: 'retired-model' },
            thinkingLevel: 'high',
          },
        },
        {
          model: {
            provider: 'faux',
            modelId: 'fresh-model',
            name: 'Fresh Model',
            reasoning: false,
            contextWindow: 128000,
          },
          thinkingLevel: 'off',
        },
        models2
      )
      expect(projected.model?.modelId).toBe('fresh-model')
      expect(projected.thinkingLevel).toBe('off')

      // 4. Submitting a prompt lazily disables broken Orchestrator + commits fallback model before prompting.
      const configureSpy = vi.spyOn(h1, 'disableOrchestratorAndConfigure')
      const promptSpy = vi.spyOn(h1, 'prompt').mockResolvedValue({ status: 'done' })
      const emitted: unknown[] = []
      await dispatchInputCommand({ type: 'prompt', text: 'Hello fallback' }, nextActive, h1, {
        emitMessage: (m) => emitted.push(m),
        log: () => undefined,
        syncActiveSessionRow: async () => undefined,
        getModelsRuntime: async () => runtime2,
      })
      expect(configureSpy).toHaveBeenCalledWith(convId, {
        model: { provider: 'faux', modelId: 'fresh-model' },
        thinkingLevel: 'off',
      })
      expect(promptSpy).toHaveBeenCalledTimes(1)
      expect(emitted).toEqual([])
      expect((await h1.agentState(convId)).model).toEqual({
        provider: 'faux',
        modelId: 'fresh-model',
      })
    } finally {
      await h1.close()
    }
  })

  it('handles signed-out missing-model reopen without throwing and emits session_error on submit', async () => {
    const { cwd, agentDir } = makeTempDirs()
    const models1 = createModels()
    const faux1 = fauxProvider({
      provider: 'faux',
      models: [{ id: 'retired-model', name: 'Retired Model', reasoning: true }],
    })
    models1.setProvider(faux1.provider)

    const h1 = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models: models1,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })
    try {
      const { conversationId: convId } = await h1.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'retired-model' },
        thinkingLevel: 'medium',
      })
      const emptyModels = createModels()
      const signedOutRuntime: AttachModelsRuntime = {
        models: emptyModels,
        chooseModel: async () => undefined,
      }

      const { ready, nextActive } = await buildAttachedConversationState(
        {
          conversationId: convId,
          rootConversationId: convId,
          cwd,
          sessionId: 'sess-signed-out',
          startedAt: new Date().toISOString(),
        },
        h1,
        signedOutRuntime,
        stubSessionIndex(),
        () => agentDir
      )
      expect(ready.model).toBeNull()
      expect(ready.notice).toContain('faux/retired-model')
      expect(nextActive.thinkingLevels).toEqual([])
      expect((await h1.agentState(convId)).model).toEqual({
        provider: 'faux',
        modelId: 'retired-model',
      })

      // projectLiveAgentModel yields null (not ghost model) when signed out.
      const projected = projectLiveAgentModel(
        { 'pi.agent': { model: { provider: 'faux', modelId: 'retired-model' } } },
        { model: null, thinkingLevel: null },
        emptyModels
      )
      expect(projected.model).toBeNull()

      const promptSpy = vi.spyOn(h1, 'prompt')
      const emitted: unknown[] = []
      await dispatchInputCommand(
        { type: 'prompt', text: 'Cannot run signed out' },
        nextActive,
        h1,
        {
          emitMessage: (m) => emitted.push(m),
          log: () => undefined,
          syncActiveSessionRow: async () => undefined,
          getModelsRuntime: async () => signedOutRuntime,
        }
      )
      expect(promptSpy).not.toHaveBeenCalled()
      expect(emitted).toEqual([
        expect.objectContaining({
          type: 'session_error',
          message: expect.stringContaining('faux/retired-model'),
        }),
      ])
    } finally {
      await h1.close()
    }
  })
})
