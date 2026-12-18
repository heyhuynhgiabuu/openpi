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
import { MemoryStorage, type EntryRecord, type JsonObject } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { conversationIdOf, entryIdOf } from '../electron/pi/durable/ids'
import { createLiveProjection } from '../electron/pi/durable/liveProjection'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { ORCHESTRATOR_REVIEW_ENTRY_KIND } from '../electron/pi/durable/orchestratorDoc'
import { toItems } from '../electron/pi/durable/sessionItems'
import {
  buildDurableSessionTrajectory,
  buildDurableSessionTree,
} from '../electron/pi/durable/sessionMapProjection'
import { projectInboxQueue } from '../electron/pi/durable/viewLiveProjection'
import { displayHiddenEntryIds } from '../electron/session/sessionTree'
import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'openpi-orch-parity-'))
  dirs.push(dir)
  const ws = path.join(dir, 'workspace')
  mkdirSync(ws, { recursive: true })
  return ws
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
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
      { id: 'executor-model', name: 'Executor Fast', reasoning: true },
    ],
  })
  models.setProvider(faux.provider)
  return { models, faux }
}

function viewMeta(id: number, cwd: string) {
  return { sessionId: `durable-${id}`, sessionName: null, cwd, model: null, thinkingLevel: null }
}

describe('openpi.orchestrator direct passthrough & hidden review projection', () => {
  it('runs direct passthrough when planner and executor match model+thinking, and switches on thinking changes', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
    const seen: Array<{ tools: string[]; section: string }> = []
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      useLocalDaemon: false,
      sandbox: 'off',
      codemode: false,
      subagents: false,
      policy: { ask: async (req) => ({ id: req.id, confirmed: true }) },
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

      const directView = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      expect(directView.orchestrator?.enabled).toBe(true)
      expect(directView.orchestrator?.direct).toBe(true)

      const filePath = path.join(cwd, 'direct.txt')
      faux.setResponses([
        (ctx) => {
          seen.push({ tools: offeredTools(ctx), section: orchestratorSectionText(ctx) })
          return fauxAssistantMessage([fauxToolCall('write', { path: filePath, content: 'ok' })], {
            stopReason: 'toolUse',
          })
        },
        () => fauxAssistantMessage([fauxText('Written directly.')]),
      ])
      const directRes = await harness.prompt(id, 'Write file directly')
      expect(directRes.status).toBe('done')
      expect(existsSync(filePath)).toBe(true)
      expect(seen[0]?.tools).toContain('write')
      expect(seen[0]?.tools).not.toContain('exit_plan_mode')
      expect(seen[0]?.section).toBe('')

      // Raising planner thinking to 'high' makes planner !== executor -> split plan mode activates
      await harness.setThinkingWithOrchestrator(id, 'high')
      const splitView = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      expect(splitView.orchestrator?.direct).toBeUndefined()

      faux.setResponses([
        (ctx) => {
          seen.push({ tools: offeredTools(ctx), section: orchestratorSectionText(ctx) })
          return fauxAssistantMessage([fauxText('Answered in plan mode.')])
        },
      ])
      await harness.prompt(id, 'Just a question')
      expect(seen[1]?.tools).toContain('exit_plan_mode')
      expect(seen[1]?.tools).not.toContain('write')
      expect(seen[1]?.section).toContain('Orchestrator mode is active — **Plan phase**')

      // Lowering back to 'medium' returns cleanly to direct passthrough
      await harness.setThinkingWithOrchestrator(id, 'medium')
      faux.setResponses([
        (ctx) => {
          seen.push({ tools: offeredTools(ctx), section: orchestratorSectionText(ctx) })
          return fauxAssistantMessage([fauxText('Back to direct.')])
        },
      ])
      await harness.prompt(id, 'Back to direct')
      expect(seen[2]?.tools).toContain('write')
      expect(seen[2]?.tools).not.toContain('exit_plan_mode')
      expect(seen[2]?.section).toBe('')
    } finally {
      await harness.close()
    }
  })

  it('hides internal openpi.orchestrator.review entries from chat, live stream, inbox queue, and JSONL tree', async () => {
    const cwd = makeTempDir()
    const { models, faux } = setupModels()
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
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
        reviewCadence: 1,
      })

      faux.setResponses([
        () =>
          fauxAssistantMessage([fauxToolCall('exit_plan_mode', { plan: 'One read.' })], {
            stopReason: 'toolUse',
          }),
        () =>
          fauxAssistantMessage([fauxToolCall('read', { path: path.join(cwd, 'x.txt') })], {
            stopReason: 'toolUse',
          }),
        () => fauxAssistantMessage([fauxText('Reviewed after cadence.')]),
      ])
      await harness.prompt(id, 'Work with cadence')

      const view = await harness.getConversationSnapshot(id, viewMeta(id, cwd))
      const reviewEntry = view.entries.find((e) => e.kind === ORCHESTRATOR_REVIEW_ENTRY_KIND)
      expect(reviewEntry?.role).toBe('custom')
      const userBubbles = conversationViewToMessages(view).filter((m) => m.role === 'user')
      expect(userBubbles.map((m) => m.text)).toEqual(['Work with cadence'])

      const inboxItems: JsonObject[] = [
        {
          id: 1,
          mode: 'steer',
          content: '[plan review] internal',
          entry: { kind: ORCHESTRATOR_REVIEW_ENTRY_KIND, data: { reason: 'cadence' } },
        },
        { id: 2, mode: 'steer', content: 'Real user steer' },
      ]
      const docs = { 'pi.inbox': { items: inboxItems } }
      expect(projectInboxQueue(docs).steering).toEqual(['Real user steer'])

      const live = createLiveProjection()
      live({}, [])
      const syntheticReview: EntryRecord = {
        id: entryIdOf(99),
        conversationId: conversationIdOf(id),
        kind: ORCHESTRATOR_REVIEW_ENTRY_KIND,
        model: [{ role: 'user', content: '[plan review] internal', timestamp: 1 }],
        data: { reason: 'cadence', turns: 1 },
      }
      const events = live(docs, [syntheticReview])
      expect(events.some((e) => e.type === 'message_start')).toBe(false)
      const queueEv = events.find((e) => e.type === 'queue_update')
      expect(queueEv).toMatchObject({ steering: ['Real user steer'] })

      const header = { sessionId: 's1', cwd, startedAt: '2026-12-18T00:00:00Z' }
      const items = toItems(header, [syntheticReview])
      expect(items[0]?.type).toBe('custom')
      const userEntry: EntryRecord = {
        id: entryIdOf(98),
        conversationId: conversationIdOf(id),
        kind: 'pi.user',
        model: [{ role: 'user', content: 'Work with cadence', timestamp: 1 }],
      }
      const tree = buildDurableSessionTree({
        sessionPath: `durable://${id}`,
        header,
        histories: [[userEntry, syntheticReview]],
      })
      expect(tree.branches[0]?.nodes.map((n) => n.role)).toEqual(['user'])
      const traj = buildDurableSessionTrajectory({
        sessionPath: `durable://${id}`,
        header,
        histories: [[userEntry, syntheticReview]],
      })
      expect(traj.rows.map((r) => r.role)).toEqual(['user'])
      const hidden = displayHiddenEntryIds([
        {
          id: 'e1',
          parentId: null,
          type: 'custom',
          customType: ORCHESTRATOR_REVIEW_ENTRY_KIND,
          timestamp: '2026-12-18T00:00:00Z',
        },
      ])
      expect(hidden.has('e1')).toBe(true)
    } finally {
      await harness.close()
    }
  })
})
