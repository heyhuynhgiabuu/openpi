import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { extractTextContent } from '../electron/pi/durable/viewEntryProjection'

const dirs: string[] = []

const PLANNER = { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'high' } as const
const EXECUTOR = { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' } as const

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'openpi-orch-handback-'))
  dirs.push(dir)
  mkdirSync(path.join(dir, 'workspace'), { recursive: true })
  return path.join(dir, 'workspace')
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function orchestratorSectionText(ctx: TranscriptContext): string {
  let active = ''
  for (const msg of ctx.messages) {
    if (msg.role !== 'system' || !msg.sections) continue
    if (Object.hasOwn(msg.sections, 'openpi-orchestrator')) {
      active = msg.sections['openpi-orchestrator'] ?? ''
    }
  }
  return active
}

function setupModels() {
  const models = createModels()
  const faux = fauxProvider({
    provider: 'faux',
    models: [
      { id: 'planner-model', name: 'Planner Pro', reasoning: true },
      { id: 'planner-v2', name: 'Planner V2', reasoning: true },
      { id: 'executor-model', name: 'Executor Fast', reasoning: true },
    ],
  })
  models.setProvider(faux.provider)
  return { models, faux }
}

function viewMeta(id: number, cwd: string) {
  return { sessionId: `durable-${id}`, sessionName: null, cwd, model: null, thinkingLevel: null }
}

function createGate() {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((r) => void (resolve = r))
  return { promise, resolve }
}

function openTestHarness(models: ReturnType<typeof createModels>, withPolicy = false) {
  return openMultiDurableHarness({
    storage: new MemoryStorage(),
    models,
    useLocalDaemon: false,
    sandbox: 'off',
    codemode: false,
    subagents: false,
    policy: withPolicy ? { ask: async (req) => ({ id: req.id, confirmed: true }) } : false,
  })
}

describe('openpi.orchestrator mid-execution steer hand-back & reconfigure safety', () => {
  it('hands back to Planner on user steer during execution, preserves pendingReview across read tools, and clears afterRun', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
    const seen: Array<{ modelId: string; section: string; users: string[] }> = []
    const execStarted = createGate()
    const allowExec = createGate()
    const harness = await openTestHarness(models)

    try {
      const { conversationId: convId } = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      await harness.setOrchestrator(convId, {
        enabled: true,
        planner: PLANNER,
        executor: EXECUTOR,
        reviewCadence: 25,
      })

      const record = (ctx: TranscriptContext, modelId: string) => {
        const users = ctx.messages
          .filter((m) => m.role === 'user')
          .map((m) => extractTextContent(m.content))
        seen.push({ modelId, section: orchestratorSectionText(ctx), users })
      }

      faux.setResponses([
        (ctx, _o, _s, model) => {
          record(ctx, model.id)
          return fauxAssistantMessage([fauxToolCall('exit_plan_mode', { plan: 'Read file.' })], {
            stopReason: 'toolUse',
          })
        },
        async (ctx, _o, _s, model) => {
          record(ctx, model.id)
          execStarted.resolve()
          await allowExec.promise
          return fauxAssistantMessage(
            [fauxToolCall('read', { path: path.join(cwd, 'step1.txt') })],
            { stopReason: 'toolUse' }
          )
        },
        // Hand-back on user steer -> Planner investigates read-only (pendingReview persists across read)
        (ctx, _o, _s, model) => {
          record(ctx, model.id)
          return fauxAssistantMessage(
            [fauxToolCall('read', { path: path.join(cwd, 'missing.txt') })],
            { stopReason: 'toolUse' }
          )
        },
        (ctx, _o, _s, model) => {
          record(ctx, model.id)
          return fauxAssistantMessage([fauxText('Reviewed steer and answered.')])
        },
      ])

      const promptPromise = harness.prompt(convId, 'Start task A')
      await execStarted.promise
      const steer = await harness.queue(convId, 'Switch approach to B', 'steer')
      allowExec.resolve()

      const [res, steerRes] = await Promise.all([promptPromise, steer.settled])
      expect(res.status).toBe('done')
      expect(steerRes.status).toBe('done')
      expect(seen.map((s) => s.modelId)).toEqual([
        'planner-model',
        'executor-model',
        'planner-model',
        'planner-model',
      ])
      expect(seen[2]?.users).toContain('Switch approach to B')
      expect(seen[2]?.section).toContain('User message arrived during execution')
      expect(seen[3]?.section).toContain('User message arrived during execution')

      // Next fresh prompt must have pendingReview cleared by afterRun
      await harness.waitIdle()
      faux.setResponses([
        (ctx, _o, _s, model) => {
          record(ctx, model.id)
          return fauxAssistantMessage([fauxText('Fresh turn.')])
        },
      ])
      await harness.prompt(convId, 'New unrelated question')
      expect(seen[4]?.section).not.toContain('User message arrived during execution')
    } finally {
      await harness.close()
    }
  })

  it('ignores withdrawn steer, defers followUp until afterRun, and keeps execute phase on mid-stream setOrchestrator', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
    const seenModels: string[] = []
    const execStarted = createGate()
    const allowExec = createGate()
    const harness = await openTestHarness(models)

    try {
      const { conversationId: convId } = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
      })
      await harness.setOrchestrator(convId, { enabled: true, planner: PLANNER, executor: EXECUTOR })

      faux.setResponses([
        (_c, _o, _s, m) => {
          seenModels.push(m.id)
          return fauxAssistantMessage(
            [fauxToolCall('exit_plan_mode', { plan: 'Run two steps.' })],
            {
              stopReason: 'toolUse',
            }
          )
        },
        async (_c, _o, _s, m) => {
          seenModels.push(m.id)
          execStarted.resolve()
          await allowExec.promise
          return fauxAssistantMessage(
            [fauxToolCall('read', { path: path.join(cwd, 'step1.txt') })],
            { stopReason: 'toolUse' }
          )
        },
        (_c, _o, _s, m) => {
          seenModels.push(m.id)
          return fauxAssistantMessage([fauxText('Executor finished cleanly.')])
        },
        // Queued followUp runs AFTER afterRun resets to the newly updated planner-v2
        (_c, _o, _s, m) => {
          seenModels.push(m.id)
          return fauxAssistantMessage([fauxText('Follow-up answered on planner-v2.')])
        },
      ])

      const promptPromise = harness.prompt(convId, 'Run task')
      await execStarted.promise

      const withdrawn = await harness.queue(convId, 'Withdrawn steer', 'steer')
      const snap = await harness.getConversationSnapshot(convId, viewMeta(convId, cwd))
      const steerItem = snap.queue.items?.find((i) => i.mode === 'steer')
      expect(steerItem).toBeDefined()
      if (steerItem) {
        expect(await harness.abortSubmission(convId, steerItem.id)).toEqual({ status: 'aborted' })
      }
      expect((await withdrawn.settled).status).toBe('unanswered')

      const followUp = await harness.queue(convId, 'Follow up after done', 'followUp')
      const reconfigured = await harness.setOrchestrator(convId, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-v2', thinkingLevel: 'high' },
        executor: EXECUTOR,
      })
      // Mid-execution reconfigure preserves executor as active slot until run finishes
      expect(reconfigured.model?.modelId).toBe('executor-model')
      const midView = await harness.getConversationSnapshot(convId, viewMeta(convId, cwd))
      expect(midView.orchestrator?.phase).toBe('execute')

      allowExec.resolve()

      const [res, followRes] = await Promise.all([promptPromise, followUp.settled])
      expect(res.status).toBe('done')
      expect(followRes.status).toBe('done')
      expect(seenModels).toEqual([
        'planner-model',
        'executor-model',
        'executor-model',
        'planner-v2',
      ])
    } finally {
      await harness.close()
    }
  })

  it('does not block in-flight direct-mode writes when switching direct -> split mid-stream', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
    const started = createGate()
    const release = createGate()
    const harness = await openTestHarness(models, true)

    try {
      const { conversationId: id } = await harness.createConversation({
        cwd,
        model: { provider: 'faux', modelId: 'planner-model' },
        thinkingLevel: 'medium',
      })
      const direct = {
        provider: 'faux',
        modelId: 'planner-model',
        thinkingLevel: 'medium',
      } as const
      await harness.setOrchestrator(id, { enabled: true, planner: direct, executor: direct })
      const target = path.join(cwd, 'mid-direct.txt')
      faux.setResponses([
        async () => {
          started.resolve()
          await release.promise
          return fauxAssistantMessage([fauxToolCall('write', { path: target, content: 'ok' })], {
            stopReason: 'toolUse',
          })
        },
        () => fauxAssistantMessage([fauxText('Done mid-stream.')]),
      ])
      const runPromise = harness.prompt(id, 'Write file')
      await started.promise
      await harness.setThinkingWithOrchestrator(id, 'high')
      release.resolve()

      expect((await runPromise).status).toBe('done')
      expect(existsSync(target)).toBe(true)
      await harness.waitIdle()
      const afterView = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      expect(afterView.orchestrator?.phase).toBe('plan')
      expect(afterView.orchestrator?.direct).toBeUndefined()
    } finally {
      await harness.close()
    }
  })
})
