import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type AssistantMessage,
} from '@earendil-works/pi-ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import type { MultiDurableHarness } from '../electron/pi/durable/multiHarnessTypes'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainActivity } from '../electron/session/durableMainActivity'
import type { DurableMainHostDeps } from '../electron/session/durableMainTypes'
import { ensureAuthorizedConversationOpen } from '../electron/session/durableOpen'
import { durableSessionPath } from '../electron/session/durablePath'
import type { NotificationCapture } from '../electron/session/notificationCapture'
import { SessionIndexStore } from '../electron/session/sessionIndex'

vi.mock('../electron/services/notificationHost', () => ({ showSystemNotification: vi.fn() }))

function seedRow(idx: SessionIndexStore, id: number, cwd: string, title = 'Restart Gate Session') {
  const now = new Date().toISOString()
  return idx.upsertDurableSession({
    path: durableSessionPath(id),
    sessionId: `durable-${id}`,
    cwd,
    workspacePath: cwd,
    title,
    createdAt: now,
    updatedAt: now,
    durableConversationId: id,
    rootConversationId: id,
    lastModel: 'faux',
    messageCount: 0,
    firstMessage: '',
  })
}

function makeModels(responses: AssistantMessage[]) {
  const faux = fauxProvider()
  if (responses.length > 0) faux.setResponses(responses)
  const models = createModels()
  models.setProvider(faux.provider)
  return { models, modelRef: { provider: faux.getModel().provider, modelId: faux.getModel().id } }
}

async function openInitial(dbPath: string, responses: AssistantMessage[], subagents: boolean) {
  const { models, modelRef } = makeModels(responses)
  const db = await openUnifiedDatabase(dbPath)
  const idx = await SessionIndexStore.open(db.db)
  const harness = await openMultiDurableHarness({
    storage: db.storage,
    models,
    useLocalDaemon: false,
    codemode: false,
    subagents,
  })
  return {
    db,
    idx,
    harness,
    modelRef,
    close: async () => (await harness.close(), await db.close()),
  }
}

async function openRestarted(dbPath: string, responses: AssistantMessage[], subagents: boolean) {
  const { models } = makeModels(responses)
  const db = await openUnifiedDatabase(dbPath)
  const idx = await SessionIndexStore.open(db.db)
  const captures: NotificationCapture[] = []
  let indexChangedCount = 0
  let resolveHarness: (h: MultiDurableHarness) => void = () => undefined
  const harnessReady = new Promise<MultiDurableHarness>((r) => {
    resolveHarness = r
  })
  // SAFETY: test double supplies only the DurableMainHostDeps callbacks read by createDurableMainActivity.
  const hostDeps = {
    log: vi.fn(),
    captureNotification: (input: NotificationCapture) => captures.push(input),
    onSessionIndexChanged: () => (indexChangedCount += 1),
  } as unknown as DurableMainHostDeps
  const activityHost = createDurableMainActivity({
    getHarness: () => harnessReady,
    getActiveConversationId: () => null,
    sessionIndex: idx,
    hostDeps,
    emitSidecarMessage: vi.fn(),
  })
  const harness = await openMultiDurableHarness({
    storage: db.storage,
    models,
    useLocalDaemon: false,
    codemode: false,
    subagents,
    onUiGateOpened: (g) => activityHost.uiGate.onDurableGateOpened(g),
    onUiGateClosed: (g) => activityHost.uiGate.onDurableGateClosed(g),
  })
  resolveHarness(harness)
  const statusOf = (id: number) =>
    activityHost.snapshot().find((e) => e.conversationId === id)?.status
  return {
    db,
    idx,
    harness,
    activityHost,
    captures,
    statusOf,
    getIndexChangedCount: () => indexChangedCount,
    close: async () => (await activityHost.close(), await harness.close(), await db.close()),
  }
}

describe('durable restart-gate background orphan fix', () => {
  let rootDir = ''
  let dbPath = ''
  let workspace = ''
  let outsideFile = ''

  beforeEach(() => {
    rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-restart-orphan-')))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    workspace = path.join(rootDir, 'ws')
    fs.mkdirSync(workspace, { recursive: true })
    outsideFile = path.join(rootDir, 'outside-approved.txt')
  })

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }))

  it('opens, tracks, notifies, and syncs sessions row when a rehydrated gate is approved before foreground open', async () => {
    const initial = await openInitial(
      dbPath,
      [
        fauxAssistantMessage(
          [fauxToolCall('write', { path: outsideFile, content: 'bg-resumed-ok' }, { id: 'w1' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage([fauxText('all done')]),
      ],
      false
    )
    const conv = await initial.harness.createConversation({
      cwd: workspace,
      model: initial.modelRef,
    })
    await seedRow(initial.idx, conv.conversationId, workspace)
    void initial.harness
      .prompt(conv.conversationId, 'write outside file', 'req-orphan-1')
      .catch(() => undefined)
    await expect.poll(async () => (await initial.harness.listPendingUiGates()).length).toBe(1)
    expect(fs.existsSync(outsideFile)).toBe(false)
    await initial.close()

    const r = await openRestarted(
      dbPath,
      [fauxAssistantMessage([fauxText('background completed cleanly')])],
      false
    )
    try {
      await expect
        .poll(() => r.statusOf(conv.conversationId), { timeout: 5_000 })
        .toBe('needs_input')
      expect(r.harness.hasConversation(conv.conversationId)).toBe(true)
      const [gate] = await r.harness.listPendingUiGates()
      expect(r.activityHost.uiGate.resolve({ id: gate?.gateId ?? '', confirmed: true })).toBe(true)

      await expect
        .poll(() => (fs.existsSync(outsideFile) ? fs.readFileSync(outsideFile, 'utf8') : ''), {
          timeout: 5_000,
        })
        .toBe('bg-resumed-ok')
      await expect
        .poll(() => r.statusOf(conv.conversationId), { timeout: 5_000 })
        .toBe('unreviewed')
      expect(await r.harness.listPendingUiGates()).toEqual([])
      expect(r.captures.some((c) => c.kind === 'needs_input')).toBe(true)
      expect(r.captures.some((c) => c.kind === 'finished')).toBe(true)

      await expect
        .poll(
          async () =>
            (
              await r.db.db.get<{ message_count: number }>(
                'select message_count from sessions where path = ?',
                durableSessionPath(conv.conversationId)
              )
            )?.message_count ?? 0,
          { timeout: 5_000 }
        )
        .toBeGreaterThanOrEqual(2)
      expect(r.getIndexChangedCount()).toBeGreaterThan(0)
    } finally {
      await r.close()
    }
  })

  it('refuses archived sessions on restart so ghost rows are never resurrected', async () => {
    const initial = await openInitial(dbPath, [], false)
    const conv = await initial.harness.createConversation({
      cwd: workspace,
      model: initial.modelRef,
    })
    await seedRow(initial.idx, conv.conversationId, workspace, 'Archived Session')
    await initial.idx.markDurableSessionsArchived(
      [durableSessionPath(conv.conversationId)],
      new Date().toISOString()
    )
    await initial.close()

    const r = await openRestarted(dbPath, [], false)
    try {
      expect(await ensureAuthorizedConversationOpen(conv.conversationId, r.harness, r.idx)).toBe(
        false
      )
      expect(r.harness.hasConversation(conv.conversationId)).toBe(false)
    } finally {
      await r.close()
    }
  })

  it('opens owning root on subagent parked gate restart without inserting subagent row into sessions', async () => {
    const initial = await openInitial(
      dbPath,
      [
        fauxAssistantMessage(
          [fauxToolCall('subagent', { task: 'write outside' }, { id: 'sr-1' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage(
          [fauxToolCall('write', { path: outsideFile, content: 'subagent-ok' }, { id: 'sub-w1' })],
          { stopReason: 'toolUse' }
        ),
        fauxAssistantMessage([fauxText('subagent done')]),
        fauxAssistantMessage([fauxText('parent done')]),
      ],
      true
    )
    const root = await initial.harness.createConversation({
      cwd: workspace,
      model: initial.modelRef,
    })
    await seedRow(initial.idx, root.conversationId, workspace, 'Parent Session')
    void initial.harness
      .prompt(root.conversationId, 'delegate outside write', 'req-sub-1')
      .catch(() => undefined)
    await expect
      .poll(async () => (await initial.harness.listPendingUiGates()).length, { timeout: 5_000 })
      .toBe(1)
    const [childGate] = await initial.harness.listPendingUiGates()
    const childId = childGate?.conversationId
    expect(childId).toBeDefined()
    expect(childId).not.toBe(root.conversationId)
    await initial.close()

    const r = await openRestarted(
      dbPath,
      [
        fauxAssistantMessage([fauxText('subagent done')]),
        fauxAssistantMessage([fauxText('parent done')]),
      ],
      true
    )
    try {
      await expect
        .poll(() => r.statusOf(root.conversationId), { timeout: 5_000 })
        .toBe('needs_input')
      expect(r.harness.hasConversation(root.conversationId)).toBe(true)
      const [pending] = await r.harness.listPendingUiGates()
      expect(r.activityHost.uiGate.resolve({ id: pending?.gateId ?? '', confirmed: true })).toBe(
        true
      )
      await expect.poll(() => fs.existsSync(outsideFile), { timeout: 5_000 }).toBe(true)
      const childRow = await r.db.db.get<{ path: string }>(
        'select path from sessions where durable_conversation_id = ?',
        childId ?? -1
      )
      expect(childRow).toBeUndefined()
    } finally {
      await r.close()
    }
  })
})
