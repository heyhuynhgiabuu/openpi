import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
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
import { ASK_EXTENSION_NAME, ASK_QUESTION_TOOL } from '../electron/pi/durable/askQuestion'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { isGateTaskStale, type PendingUiGateSummary } from '../electron/pi/durable/uiGate'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { encodeAskQuestionResponse } from '../src/lib/askQuestionTypes'

const dirs: string[] = []

function makeTempDirs() {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-ask-durable-'))
  dirs.push(root)
  const cwd = path.join(root, 'workspace')
  mkdirSync(cwd, { recursive: true })
  return { root, cwd, dbPath: path.join(root, 'openpi.sqlite') }
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function setupModels() {
  const models = createModels()
  const faux = fauxProvider({
    provider: 'faux',
    models: [
      { id: 'planner-model', name: 'Planner', reasoning: true },
      { id: 'executor-model', name: 'Executor', reasoning: true },
    ],
  })
  models.setProvider(faux.provider)
  return { models, faux }
}

function lastToolResultText(ctx: TranscriptContext): string {
  for (let i = ctx.messages.length - 1; i >= 0; i -= 1) {
    const msg = ctx.messages[i]
    if (msg.role === 'toolResult') {
      return msg.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
    }
  }
  return ''
}

function waitForAskGate(opened: PendingUiGateSummary[]): Promise<PendingUiGateSummary> {
  return new Promise((resolve) => {
    const poll = () => {
      const hit = opened.find((g) => g.request.method === 'ask_question')
      if (hit) resolve(hit)
      else setTimeout(poll, 10)
    }
    poll()
  })
}

function offeredTools(ctx: TranscriptContext): string[] {
  const active = new Set<string>()
  for (const msg of ctx.messages) {
    if (msg.role !== 'system') continue
    for (const r of msg.toolsRemoved ?? []) active.delete(r.name)
    for (const a of msg.toolsAdded ?? []) active.add(a.name)
  }
  return [...active]
}

const PLANNER_MODEL = { provider: 'faux', modelId: 'planner-model' } as const

const openTestHarness = (opts: Parameters<typeof openMultiDurableHarness>[0]) =>
  openMultiDurableHarness({ useLocalDaemon: false, sandbox: 'off', codemode: false, ...opts })

const askCall = (
  questions: Array<{ question: string; options: string[]; is_multi_select?: boolean }>
) =>
  fauxAssistantMessage([fauxToolCall(ASK_QUESTION_TOOL, { questions })], { stopReason: 'toolUse' })

describe('openpi.ask durable extension', () => {
  it('parks durably across SQLite restart, wakes with formatted answers, and allows Orchestrator Plan + Strict mode', async () => {
    const { cwd, dbPath } = makeTempDirs()
    const { models, faux } = setupModels()
    const opened: PendingUiGateSummary[] = []
    let seenToolResult = ''
    let convId = 0
    let gateId = ''

    const db1 = await openUnifiedDatabase(dbPath)
    const h1 = await openTestHarness({
      storage: db1.storage,
      models,
      subagents: false,
      policy: true,
      onUiGateOpened: (g) => opened.push(g),
    })
    let db1Closed = false
    try {
      convId = (await h1.createConversation({ cwd, model: PLANNER_MODEL })).conversationId
      await h1.setConversationPermissionMode(convId, 'strict')
      await h1.setOrchestrator(convId, {
        enabled: true,
        planner: { provider: 'faux', modelId: 'planner-model', thinkingLevel: 'medium' },
        executor: { provider: 'faux', modelId: 'executor-model', thinkingLevel: 'low' },
      })
      faux.setResponses([
        () =>
          askCall([
            {
              question: 'Pick a transport?',
              options: ['(Recommended) IPC', 'HTTP'],
              is_multi_select: true,
            },
            { question: 'Ship docs too?', options: ['Yes', 'Skip docs'] },
          ]),
      ])
      const run1 = h1.prompt(convId, 'Design the feature')
      const gate = await waitForAskGate(opened)
      gateId = gate.gateId
      expect(gate.request.method).toBe('ask_question')
      expect(gate.request.context?.conversationId).toBe(convId)
      await h1.close()
      db1.close()
      db1Closed = true
      await run1.catch(() => undefined)
    } finally {
      await h1.close().catch(() => undefined)
      if (!db1Closed) db1.close()
    }

    // Reopen fresh SQLite + harness to simulate full Electron restart.
    const reopened: PendingUiGateSummary[] = []
    const db2 = await openUnifiedDatabase(dbPath)
    const h2 = await openTestHarness({
      storage: db2.storage,
      models,
      subagents: false,
      policy: true,
      onUiGateOpened: (g) => reopened.push(g),
    })
    try {
      const pending = await h2.listPendingUiGates()
      expect(pending.some((g) => g.gateId === gateId && g.request.method === 'ask_question')).toBe(
        true
      )
      expect(reopened.some((g) => g.gateId === gateId)).toBe(true)

      faux.setResponses([
        (ctx) => {
          seenToolResult = lastToolResultText(ctx)
          return fauxAssistantMessage([fauxText('Got your preferences!')])
        },
      ])

      const resolved = await h2.resolveUiGate({
        id: gateId,
        value: encodeAskQuestionResponse({
          answers: [
            { questionIndex: 0, selected: ['(Recommended) IPC'], other: 'with Zod' },
            { questionIndex: 1, selected: [], skipped: true },
          ],
        }),
      })
      expect(resolved).toBe(true)
      await h2.waitIdle()
      expect(seenToolResult).toBe('A1: (Recommended) IPC; Other: with Zod\nA2: (Skipped)')
      expect(await h2.listPendingUiGates()).toEqual([])
    } finally {
      await h2.close()
      db2.close()
    }
  })

  it('handles dismissal, malformed JSON payload, and abort cleanup without throwing', async () => {
    const { cwd } = makeTempDirs()
    const { models, faux } = setupModels()
    const opened: PendingUiGateSummary[] = []
    const closed: PendingUiGateSummary[] = []
    const results: string[] = []
    const harness = await openTestHarness({
      storage: new MemoryStorage(),
      models,
      subagents: false,
      policy: false,
      onUiGateOpened: (g) => opened.push(g),
      onUiGateClosed: (g) => closed.push(g),
    })
    try {
      const { conversationId: id } = await harness.createConversation({ cwd, model: PLANNER_MODEL })
      faux.setResponses([
        () => askCall([{ question: 'Q1?', options: ['A', 'B'] }]),
        (ctx) => {
          results.push(lastToolResultText(ctx))
          return askCall([{ question: 'Q2?', options: ['C', 'D'] }])
        },
        (ctx) => {
          results.push(lastToolResultText(ctx))
          return fauxAssistantMessage([fauxText('Done')])
        },
      ])

      const run = harness.prompt(id, 'Ask twice')
      const g1 = await waitForAskGate(opened)
      await harness.resolveUiGate({ id: g1.gateId, cancelled: true })
      opened.length = 0
      const g2 = await waitForAskGate(opened)
      await harness.resolveUiGate({ id: g2.gateId, value: '{not valid json' })
      expect((await run).status).toBe('done')
      expect(results[0]).toContain('dismissed')
      expect(results[1]).toContain('invalid response')

      opened.length = 0
      closed.length = 0
      faux.setResponses([() => askCall([{ question: 'Q3?', options: ['X', 'Y'] }])])
      const abortedRun = harness.prompt(id, 'Will abort')
      const g3 = await waitForAskGate(opened)
      await harness.abort(id)
      await abortedRun.catch(() => undefined)
      expect(await harness.listPendingUiGates()).toEqual([])
      expect(closed.some((g) => g.gateId === g3.gateId)).toBe(true)
    } finally {
      await harness.close()
    }
  })

  it('excludes openpi.ask from child subagents while preserving it on forked root sessions after MCP reconciliation', async () => {
    const { cwd } = makeTempDirs()
    const { models, faux } = setupModels()
    const childTools: string[][] = []
    const forkTools: string[][] = []
    const harness = await openTestHarness({
      storage: new MemoryStorage(),
      models,
      subagents: true,
      policy: false,
    })
    try {
      const { conversationId: id } = await harness.createConversation({ cwd, model: PLANNER_MODEL })
      faux.setResponses([
        () =>
          fauxAssistantMessage(
            [fauxToolCall('subagent', { title: 'Worker', task: 'Check tools' })],
            { stopReason: 'toolUse' }
          ),
        async (ctx) => {
          await harness.syncWorkspaceTrust(cwd)
          childTools.push(offeredTools(ctx))
          return fauxAssistantMessage([fauxText('Child done')])
        },
        () => fauxAssistantMessage([fauxText('Parent done')]),
      ])
      expect((await harness.prompt(id, 'Spawn child')).status).toBe('done')
      expect(childTools).toHaveLength(1)
      expect(childTools[0]).not.toContain(ASK_QUESTION_TOOL)
      expect(ASK_EXTENSION_NAME).toBe('openpi.ask')

      const forkId = await harness.fork(id, undefined, {
        sessionId: 'fork-ask-test',
        cwd,
        startedAt: new Date().toISOString(),
      })
      await harness.syncWorkspaceTrust(cwd)
      faux.setResponses([
        (ctx) => {
          forkTools.push(offeredTools(ctx))
          return fauxAssistantMessage([fauxText('Fork done')])
        },
      ])
      expect((await harness.prompt(forkId, 'Check fork tools')).status).toBe('done')
      expect(forkTools).toHaveLength(1)
      expect(forkTools[0]).toContain(ASK_QUESTION_TOOL)
    } finally {
      await harness.close()
    }
  })

  it('preserves ask: gate staleness windows without weakening beforeTool gate staleness', () => {
    const execState = { state: { status: 'running', checkpoint: { phase: 'execute' } } }
    const pendState = { state: { status: 'pending', checkpoint: { phase: 'execute' } } }
    const wakeState = {
      state: { status: 'running', checkpoint: { phase: 'execute', wake: { kind: 'signal' } } },
    }
    expect(isGateTaskStale(execState)).toBe(true)
    expect(isGateTaskStale(execState, 'ask:c1')).toBe(false)
    expect(isGateTaskStale(pendState, 'ask:c1')).toBe(false)
    expect(isGateTaskStale(wakeState, 'ask:c1')).toBe(true)
    expect(isGateTaskStale({ state: { status: 'sleeping' } }, 'ask:c1')).toBe(false)
    expect(isGateTaskStale({ state: { status: 'sleeping' }, abortRequested: true }, 'ask:c1')).toBe(
      true
    )
  })
})
