import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'openpi-orch-mode-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'workspace'), { recursive: true })
  return path.join(dir, 'workspace')
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

function offeredToolNames(ctx: TranscriptContext): string[] {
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

describe('openpi.orchestrator durable lifecycle & tools', () => {
  it('enables in plan mode, transitions via exit_plan_mode / enter_plan_mode, and resets on afterRun', async () => {
    const cwd = makeTempDir()
    const storage = new MemoryStorage()
    const { models, faux } = setupModels()
    const seenRequests: Array<{ modelId: string; toolNames: string[] }> = []

    const harness = await openMultiDurableHarness({
      storage,
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
        thinkingLevel: 'medium',
      })
      const id = created.conversationId
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
        reviewCadence: 10,
      })

      faux.setResponses([
        (ctx, _opts, _state, model) => {
          seenRequests.push({ modelId: model.id, toolNames: offeredToolNames(ctx) })
          return fauxAssistantMessage(
            [fauxToolCall('exit_plan_mode', { plan: 'Step 1: edit file. Step 2: verify.' })],
            { stopReason: 'toolUse' }
          )
        },
        (ctx, _opts, _state, model) => {
          seenRequests.push({ modelId: model.id, toolNames: offeredToolNames(ctx) })
          return fauxAssistantMessage(
            [
              fauxToolCall('enter_plan_mode', {
                summary: 'Hit ambiguity on step 1',
                reason: 'design decision',
              }),
            ],
            { stopReason: 'toolUse' }
          )
        },
        (ctx, _opts, _state, model) => {
          seenRequests.push({ modelId: model.id, toolNames: offeredToolNames(ctx) })
          return fauxAssistantMessage(
            [fauxToolCall('exit_plan_mode', { plan: 'Updated plan: finish directly.' })],
            { stopReason: 'toolUse' }
          )
        },
        (ctx, _opts, _state, model) => {
          seenRequests.push({ modelId: model.id, toolNames: offeredToolNames(ctx) })
          return fauxAssistantMessage([fauxText('All done and verified.')])
        },
      ])

      const result = await harness.prompt(id, 'Implement feature X')
      expect(result.status).toBe('done')
      expect(result.answerText).toContain('All done and verified.')

      // Turn 1: Planner in plan mode — exit_plan_mode offered, write/edit/enter_plan_mode hidden
      expect(seenRequests[0]?.modelId).toBe('planner-model')
      expect(seenRequests[0]?.toolNames).toContain('exit_plan_mode')
      expect(seenRequests[0]?.toolNames).not.toContain('enter_plan_mode')
      expect(seenRequests[0]?.toolNames).not.toContain('write')
      expect(seenRequests[0]?.toolNames).not.toContain('edit')

      // Turn 2: Executor in execute mode — enter_plan_mode + write/edit offered, exit_plan_mode hidden
      expect(seenRequests[1]?.modelId).toBe('executor-model')
      expect(seenRequests[1]?.toolNames).toContain('enter_plan_mode')
      expect(seenRequests[1]?.toolNames).toContain('write')
      expect(seenRequests[1]?.toolNames).toContain('edit')
      expect(seenRequests[1]?.toolNames).not.toContain('exit_plan_mode')

      // Turn 3: Back on Planner after enter_plan_mode
      expect(seenRequests[2]?.modelId).toBe('planner-model')
      expect(seenRequests[2]?.toolNames).toContain('exit_plan_mode')

      // Turn 4: Back on Executor after second exit_plan_mode
      expect(seenRequests[3]?.modelId).toBe('executor-model')

      // After final answer (`afterRun` reset): conversation is back on Planner + plan phase
      await harness.waitIdle()
      const afterAgent = await harness.agentState(id)
      expect(afterAgent.model).toEqual({ provider: 'faux', modelId: 'planner-model' })
      expect(afterAgent.thinkingLevel).toBe('high')

      const view = await harness.getConversationSnapshot(id, {
        sessionId: `durable-${id}`,
        sessionName: null,
        cwd,
        model: null,
        thinkingLevel: null,
      })
      expect(view.orchestrator?.enabled).toBe(true)
      expect(view.orchestrator?.phase).toBe('plan')
      expect(view.model?.modelId).toBe('planner-model')
      expect(view.thinkingLevel).toBe('high')
    } finally {
      await harness.close()
    }
  })

  it('rejects same-round parallel [exit_plan_mode, edit] via ToolTask.beforeTool', async () => {
    const cwd = makeTempDir()
    const storage = new MemoryStorage()
    const { models, faux } = setupModels()
    const seenModels: string[] = []

    const harness = await openMultiDurableHarness({
      storage,
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      const id = created.conversationId
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
      })

      faux.setResponses([
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage(
            [
              fauxToolCall('exit_plan_mode', { plan: 'Try parallel edit' }),
              fauxToolCall('edit', { path: 'a.ts', oldText: 'a', newText: 'b' }),
            ],
            { stopReason: 'toolUse' }
          )
        },
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage([fauxText('Stopped after block.')])
        },
      ])

      const result = await harness.prompt(id, 'Try racing')
      expect(result.status).toBe('done')
      // Both turns stayed on planner because exit_plan_mode was blocked alongside edit
      expect(seenModels).toEqual(['planner-model', 'planner-model'])
    } finally {
      await harness.close()
    }
  })

  it('triggers OrchestratorCadenceTask via afterTools at reviewCadence without ReadAfterWrite', async () => {
    const cwd = makeTempDir()
    const storage = new MemoryStorage()
    const { models, faux } = setupModels()
    const seenModels: string[] = []
    const seenSteerTexts: string[] = []

    const harness = await openMultiDurableHarness({
      storage,
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: false,
    })

    try {
      const created = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      const id = created.conversationId
      await harness.setOrchestrator(id, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
        reviewCadence: 1,
      })

      faux.setResponses([
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage([fauxToolCall('exit_plan_mode', { plan: 'Run one tool.' })], {
            stopReason: 'toolUse',
          })
        },
        (_ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          return fauxAssistantMessage(
            [fauxToolCall('read', { path: path.join(cwd, 'missing.txt') })],
            { stopReason: 'toolUse' }
          )
        },
        (ctx, _opts, _state, model) => {
          seenModels.push(model.id)
          for (const msg of ctx.messages) {
            if (msg.role === 'user' && typeof msg.content === 'string') {
              seenSteerTexts.push(msg.content)
            }
          }
          return fauxAssistantMessage([fauxText('Planner reviewed after cadence.')])
        },
      ])

      const result = await harness.prompt(id, 'Work with cadence 1')
      expect(result.status).toBe('done')
      expect(result.answerText).toContain('Planner reviewed after cadence.')
      expect(seenModels).toEqual(['planner-model', 'executor-model', 'planner-model'])
      expect(seenSteerTexts.some((t) => t.includes('[plan review]'))).toBe(true)
    } finally {
      await harness.close()
    }
  })
})
