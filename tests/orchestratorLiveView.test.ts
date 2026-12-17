import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createOpenPiSettingsStore } from '../electron/services/settingsStore'
import type {
  ActiveDurableContext,
  DurableMainCommandDeps,
} from '../electron/session/durableMainCommands'
import {
  handleSetModelCommand,
  handleSetOrchestratorCommand,
} from '../electron/session/durableMainModelCommands'
import {
  clearPendingSessionState,
  getPendingModel,
  getPendingOrchestrator,
  getPendingThinkingLevel,
  setPendingModel,
  setPendingOrchestrator,
  setPendingThinkingLevel,
} from '../electron/session/pendingSessionState'
import { createConversationViewClient } from '../src/lib/conversationViewClient'

const dirs: string[] = []

function makeEnv(): { agentDir: string; cwd: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-orch-live-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const cwd = path.join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  return { agentDir, cwd }
}

afterEach(() => {
  clearPendingSessionState()
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

async function waitForCondition(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error('Timed out waiting for live ConversationView condition')
}

describe('Orchestrator live ConversationView patches & deferred state', () => {
  it('delivers live orchestrator patches on an existing subscribed conversation, falls back stale saved executor, and clears on plain set_model', async () => {
    const { agentDir, cwd } = makeEnv()
    const settings = createOpenPiSettingsStore({ agentDir })
    // Saved executor points to a removed model; enabling with a valid planner must fall back to planner with low thinking
    settings.saveSettings('global', {
      orchestrator: {
        executor: { provider: 'removed', modelId: 'ghost-model', thinkingLevel: 'high' },
      },
    })

    const models = createModels()
    const faux = fauxProvider({
      provider: 'anthropic',
      models: [
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', reasoning: true },
        { id: 'claude-fable-5', name: 'Claude Fable 5', reasoning: true },
      ],
    })
    models.setProvider(faux.provider)

    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      userAgentDir: agentDir,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
        thinkingLevel: 'medium',
      })
      const id = created.conversationId
      const client = createConversationViewClient()

      const stop = await harness.subscribeView(
        id,
        () => ({
          sessionId: `durable-${id}`,
          sessionName: null,
          cwd,
          model: null,
          thinkingLevel: null,
        }),
        (patch) => {
          client.apply(patch)
        },
        { flushMs: 16 }
      )

      const active: ActiveDurableContext = {
        conversationId: id,
        rootConversationId: id,
        ownerTaskId: null,
        sessionId: `durable-${id}`,
        cwd,
        startedAt: new Date().toISOString(),
        sessionName: null,
        model: {
          id: 'claude-opus-5-5',
          name: 'Claude Opus 5.5',
          provider: 'anthropic',
          reasoning: true,
          contextWindow: 200_000,
        },
        thinkingLevel: 'medium',
        thinkingLevels: ['off', 'minimal', 'low', 'medium', 'high'],
        streaming: false,
      }

      const deps: DurableMainCommandDeps = {
        getActive: () => active,
        getHarness: async () => harness,
        getModelsRuntime: async () =>
          ({
            models,
            chooseModel: async () => null,
          }) as unknown as Awaited<ReturnType<DurableMainCommandDeps['getModelsRuntime']>>,
        getAgentDir: () => agentDir,
        emitMessage: () => undefined,
        log: () => undefined,
        syncActiveSessionRow: async () => undefined,
        openForkedConversation: async () => {
          throw new Error('unused')
        },
        switchActiveBranch: async () => {
          throw new Error('unused')
        },
        reloadActive: async () => {
          throw new Error('unused')
        },
      }

      expect(client.current?.orchestrator).toBeUndefined()

      const enableRes = await handleSetOrchestratorCommand(
        {
          type: 'set_orchestrator',
          requestId: 'req-1',
          enabled: true,
          planner: { provider: 'anthropic', modelId: 'claude-fable-5', thinkingLevel: 'high' },
        },
        active,
        harness,
        deps
      )
      expect(enableRes).toEqual({ type: 'provider_mutation_result', requestId: 'req-1' })

      await waitForCondition(() => client.current?.orchestrator?.enabled === true)
      expect(client.current?.orchestrator?.phase).toBe('plan')
      expect(client.current?.orchestrator?.planner.modelId).toBe('claude-fable-5')
      expect(client.current?.orchestrator?.planner.thinkingLevel).toBe('high')
      // Stale saved executor fell back to planner model with 'low' thinking (not copying planner's 'high')
      expect(client.current?.orchestrator?.executor.modelId).toBe('claude-fable-5')
      expect(client.current?.orchestrator?.executor.thinkingLevel).toBe('low')
      expect(client.current?.model?.modelId).toBe('claude-fable-5')
      expect(client.current?.thinkingLevel).toBe('high')

      // Selecting a plain model atomically disables Orchestrator and clears it in live view
      await handleSetModelCommand(
        {
          type: 'set_model',
          provider: 'anthropic',
          modelId: 'claude-opus-5-5',
          thinkingLevel: 'medium',
        },
        active,
        harness,
        deps
      )
      await waitForCondition(() => client.current?.orchestrator === undefined)
      expect(client.current?.model?.modelId).toBe('claude-opus-5-5')
      expect(client.current?.thinkingLevel).toBe('medium')

      // Re-enabling with the exact same model + thinking still updates live view
      await handleSetOrchestratorCommand(
        {
          type: 'set_orchestrator',
          enabled: true,
          planner: { provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'medium' },
        },
        active,
        harness,
        deps
      )
      await waitForCondition(() => client.current?.orchestrator?.enabled === true)
      expect(client.current?.orchestrator?.planner.modelId).toBe('claude-opus-5-5')

      // Even if cached active.thinkingLevel matches nextThinking ('high') while live AgentDoc
      // drifted to Executor's 'low', plain set_model must write 'high' onto AgentDoc
      settings.saveSettings('global', {
        modelThinkingLevels: { 'anthropic/claude-fable-5': 'high' },
      })
      await harness.configure(id, { thinkingLevel: 'low' })
      active.thinkingLevel = 'high'
      await handleSetModelCommand(
        { type: 'set_model', provider: 'anthropic', modelId: 'claude-fable-5' },
        active,
        harness,
        deps
      )
      expect((await harness.agentState(id)).thinkingLevel).toBe('high')

      // Subagent conversations must reject Orchestrator enablement
      await expect(
        handleSetOrchestratorCommand(
          { type: 'set_orchestrator', enabled: true },
          { ...active, ownerTaskId: 42 },
          harness,
          deps
        )
      ).rejects.toThrow(/subagent/i)

      await stop()
    } finally {
      await harness.close()
    }
  })

  it('clears pending orchestrator when a plain pending model is selected on a deferred workspace', () => {
    setPendingOrchestrator({
      enabled: true,
      planner: { provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'high' },
    })
    setPendingThinkingLevel('high')
    expect(getPendingOrchestrator()?.enabled).toBe(true)

    setPendingModel({ provider: 'anthropic', modelId: 'claude-fable-5' })
    expect(getPendingModel()).toEqual({ provider: 'anthropic', modelId: 'claude-fable-5' })
    expect(getPendingOrchestrator()).toBeNull()
    expect(getPendingThinkingLevel()).toBe('high')

    clearPendingSessionState()
    expect(getPendingModel()).toBeNull()
    expect(getPendingThinkingLevel()).toBeNull()
    expect(getPendingOrchestrator()).toBeNull()
  })
})
