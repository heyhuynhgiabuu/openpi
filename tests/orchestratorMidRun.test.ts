import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { AgentDoc, createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { conversationIdOf } from '../electron/pi/durable/ids'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createOrchestratorExtension } from '../electron/pi/durable/orchestrator'
import { applyOrchestratorPhaseInTx, OrchestratorDoc } from '../electron/pi/durable/orchestratorDoc'
import { OrchestratorHandbackTask } from '../electron/pi/durable/orchestratorTasks'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'openpi-orch-midrun-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'workspace'), { recursive: true })
  return path.join(dir, 'workspace')
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function offeredTools(ctx: TranscriptContext): string[] {
  const active = new Set<string>()
  for (const msg of ctx.messages) {
    if (msg.role !== 'system') continue
    for (const removed of msg.toolsRemoved ?? []) active.delete(removed.name)
    for (const added of msg.toolsAdded ?? []) active.add(added.name)
  }
  return [...active]
}

function setupModels() {
  const models = createModels()
  const faux = fauxProvider({
    provider: 'faux',
    models: [
      { id: 'planner-model', name: 'Planner Pro', reasoning: true },
      { id: 'executor-model', name: 'Executor Fast', reasoning: true },
    ],
  })
  models.setProvider(faux.provider)
  return { models, faux }
}

function createGate() {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((r) => void (resolve = r))
  return { promise, resolve }
}

describe('openpi.orchestrator mid-run transitions & deferred tool sync', () => {
  it('blocks enter_plan_mode and restores direct tools when switching split(execute) -> direct mid-run', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
    const started = createGate()
    const release = createGate()
    const seenTools: string[][] = []
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })

    try {
      const { conversationId: id } = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'low' },
      })
      faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('exit_plan_mode', { plan: 'Step 1' })], {
            stopReason: 'toolUse',
          }),
        async () => {
          started.resolve()
          await release.promise
          return fauxAssistantMessage([fauxToolCall('enter_plan_mode', { summary: 'Done' })], {
            stopReason: 'toolUse',
          })
        },
        (ctx) => {
          seenTools.push(offeredTools(ctx))
          return fauxAssistantMessage([fauxText('Finished in direct mode.')])
        },
      ])

      const run = harness.prompt(id, 'Run task')
      await started.promise
      await harness.setThinkingWithOrchestrator(id, 'high')
      release.resolve()

      expect((await run).status).toBe('done')
      expect(seenTools[0]).toContain('write')
      expect(seenTools[0]).not.toContain('enter_plan_mode')
      expect(seenTools[0]).not.toContain('exit_plan_mode')

      const view = await harness.getConversationSnapshot(id, {
        sessionId: `durable-${id}`,
        sessionName: null,
        cwd,
        model: null,
        thinkingLevel: null,
      })
      expect(view.orchestrator?.direct).toBe(true)
      expect(view.orchestrator?.phase).toBe('plan')
      const blocked = view.entries.find((e) => e.toolName === 'enter_plan_mode')
      expect(blocked?.isError).toBe(true)
    } finally {
      await harness.close()
    }
  })

  it('syncs deferred execute modelTools even when OrchestratorHandbackTask takes early no-op after steer withdrawal', async () => {
    const cwd = makeTempDir()
    const { models } = setupModels()
    const registry = createRegistry()
    registry.install(createOrchestratorExtension())
    const harness = await Harness.open(
      new MemoryStorage(),
      { models, registry },
      BACKGROUND_CONTEXT
    )

    try {
      const conv = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { cwd, model: { provider: 'faux', modelId: 'planner-model' } },
        },
        BACKGROUND_CONTEXT
      )
      const convId = conversationIdOf(Number(conv.id))
      await harness.commit(async (tx) => {
        const orch = await tx.doc(OrchestratorDoc, convId)
        orch.enabled = true
        orch.planner = { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' }
        orch.executor = { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' }
        await applyOrchestratorPhaseInTx(tx, convId, orch, 'plan')
        // Simulate exit_plan_mode leaving modelTools in plan mode via deferModelTools: true
        await applyOrchestratorPhaseInTx(tx, convId, orch, 'execute', { deferModelTools: true })
        await tx.createTask(
          OrchestratorHandbackTask,
          {},
          { ownership: { kind: 'conversation' }, conversationId: convId }
        )
      }, BACKGROUND_CONTEXT)

      await harness.waitForIdle(BACKGROUND_CONTEXT)
      const agent = await harness.snapshot(AgentDoc, convId, BACKGROUND_CONTEXT)
      const orch = await harness.snapshot(OrchestratorDoc, convId, BACKGROUND_CONTEXT)
      expect(orch?.phase).toBe('execute')
      expect(agent?.modelTools).toEqual({
        add: ['enter_plan_mode'],
        remove: ['exit_plan_mode'],
      })
    } finally {
      await harness.close(BACKGROUND_CONTEXT)
    }
  })

  it('applies executor thinkingLevel to AgentDoc when a mid-run thinking tweak flips direct -> split', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
    const started = createGate()
    const release = createGate()
    const seenThinking: Array<string | undefined> = []
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })
    try {
      const { conversationId: id } = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
        thinkingLevel: 'medium',
      })
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'medium' },
        executor: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'medium' },
      })

      faux.setResponses([
        async () => {
          started.resolve()
          await release.promise
          return fauxAssistantMessage([fauxToolCall('read', { path: 'README.md' })], {
            stopReason: 'toolUse',
          })
        },
        (_ctx, options) => {
          seenThinking.push(options?.reasoning)
          return fauxAssistantMessage([fauxText('Done in split execute.')])
        },
      ])

      const run = harness.prompt(id, 'Read README')
      await started.promise
      const applied = await harness.setThinkingWithOrchestrator(id, 'high')
      expect(applied).toBe('medium')
      release.resolve()

      expect((await run).status).toBe('done')
      expect(seenThinking).toEqual(['medium'])
      const view = await harness.getConversationSnapshot(id, {
        sessionId: `durable-${id}`,
        sessionName: null,
        cwd,
        model: null,
        thinkingLevel: null,
      })
      expect(view.orchestrator?.direct).toBeFalsy()
      expect(view.orchestrator?.planner.thinkingLevel).toBe('high')
      expect(view.orchestrator?.executor.thinkingLevel).toBe('medium')
    } finally {
      await harness.close()
    }
  })
})
