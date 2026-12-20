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
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { durableSessionPath } from '../electron/session/durablePath'
import { listInactiveDurableConversationIds } from '../electron/session/durableSessionQueries'
import { SessionIndexStore } from '../electron/session/sessionIndex'

function makeModels(responses: AssistantMessage[]) {
  const faux = fauxProvider()
  if (responses.length > 0) faux.setResponses(responses)
  const models = createModels()
  models.setProvider(faux.provider)
  return { models, modelRef: { provider: faux.getModel().provider, modelId: faux.getModel().id } }
}

function seedRow(idx: SessionIndexStore, id: number, cwd: string, title: string) {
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

describe('durable lifecycle abort & startup pre-abort for archived/deleted sessions', () => {
  let rootDir = ''
  let dbPath = ''
  let workspace = ''
  let outsideFile = ''

  beforeEach(() => {
    rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-lifecycle-abort-')))
    dbPath = path.join(rootDir, 'openpi.sqlite')
    workspace = path.join(rootDir, 'ws')
    fs.mkdirSync(workspace, { recursive: true })
    outsideFile = path.join(rootDir, 'outside-archived.txt')
  })

  afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }))

  it('abort({ background: true }) aborts an untracked root + background subagent, stops registry, and prunes parked gates', async () => {
    const { models, modelRef } = makeModels([
      fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' }, { id: 'ts-1' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(
        [fauxToolCall('subagent_spawn', { name: 'Worker', task: 'write outside' }, { id: 'sp-1' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage(
        [fauxToolCall('write', { path: outsideFile, content: 'should-not-land' }, { id: 'w-bg' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage([fauxText('spawned worker')]),
      fauxAssistantMessage([fauxText('worker done')]),
    ])
    const db1 = await openUnifiedDatabase(dbPath)
    const h1 = await openMultiDurableHarness({
      storage: db1.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: true,
    })
    const root = await h1.createConversation({ cwd: workspace, model: modelRef })
    void h1.prompt(root.conversationId, 'spawn bg worker', 'req-bg-1').catch(() => undefined)
    await expect
      .poll(
        async () =>
          (await h1.listPendingUiGates()).filter((g) => g.conversationId !== root.conversationId)
            .length,
        { timeout: 5_000 }
      )
      .toBe(1)

    // Ordinary Esc abort (without background: true) must NOT kill the persistent background subagent.
    await h1.abort(root.conversationId)
    expect(
      (await h1.listPendingUiGates()).filter((g) => g.conversationId !== root.conversationId).length
    ).toBe(1)
    await h1.close()
    await db1.close()

    // Reopen fresh harness: root is NOT tracked in `tracked`. Lifecycle abort must still work.
    const onGateClosed = vi.fn()
    const db2 = await openUnifiedDatabase(dbPath)
    const h2 = await openMultiDurableHarness({
      storage: db2.storage,
      models: makeModels([]).models,
      useLocalDaemon: false,
      codemode: false,
      subagents: true,
      onUiGateClosed: onGateClosed,
    })
    try {
      expect(h2.hasConversation(root.conversationId)).toBe(false)
      expect((await h2.listPendingUiGates()).length).toBe(1)

      await h2.abort(root.conversationId, { background: true })

      expect(await h2.listPendingUiGates()).toEqual([])
      expect(onGateClosed).toHaveBeenCalledTimes(1)
      expect(fs.existsSync(outsideFile)).toBe(false)
    } finally {
      await h2.close()
      await db2.close()
    }
  })

  it('startup pre-abort prunes archived parked gates without emitting onUiGateOpened and keeps live sibling gates intact', async () => {
    const liveOutside = path.join(rootDir, 'outside-live.txt')
    const { models, modelRef } = makeModels([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: outsideFile, content: 'archived-write' }, { id: 'w-arch' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage(
        [fauxToolCall('write', { path: liveOutside, content: 'live-write' }, { id: 'w-live' })],
        { stopReason: 'toolUse' }
      ),
    ])

    const db1 = await openUnifiedDatabase(dbPath)
    const idx1 = await SessionIndexStore.open(db1.db)
    const h1 = await openMultiDurableHarness({
      storage: db1.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    const archived = await h1.createConversation({ cwd: workspace, model: modelRef })
    const live = await h1.createConversation({ cwd: workspace, model: modelRef })
    await seedRow(idx1, archived.conversationId, workspace, 'Archived')
    await seedRow(idx1, live.conversationId, workspace, 'Live')

    void h1.prompt(archived.conversationId, 'write archived', 'req-arch').catch(() => undefined)
    await expect
      .poll(async () => (await h1.listPendingUiGates()).length, { timeout: 5_000 })
      .toBe(1)
    void h1.prompt(live.conversationId, 'write live', 'req-live').catch(() => undefined)
    await expect
      .poll(async () => (await h1.listPendingUiGates()).length, { timeout: 5_000 })
      .toBe(2)

    // Mark the first session archived in SQLite (simulating crash/legacy state before restart).
    await idx1.markDurableSessionsArchived(
      [durableSessionPath(archived.conversationId)],
      new Date().toISOString()
    )
    await h1.close()
    await db1.close()

    // Restart with `listInactiveConversationIds` wired: archived gate must be pruned silently,
    // while live sibling gate must still rehydrate and emit `onUiGateOpened`.
    const openedGates: number[] = []
    const db2 = await openUnifiedDatabase(dbPath)
    const h2 = await openMultiDurableHarness({
      storage: db2.storage,
      models: makeModels([fauxAssistantMessage([fauxText('done')])]).models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
      listInactiveConversationIds: () => listInactiveDurableConversationIds(db2.db),
      onUiGateOpened: (gate) => openedGates.push(gate.conversationId),
    })
    try {
      const pending = await h2.listPendingUiGates()
      expect(pending.map((g) => g.conversationId)).toEqual([live.conversationId])
      expect(openedGates).toEqual([live.conversationId])

      // Opening the live conversation calls `harness.resume()`: archived task must NOT write file.
      await h2.openConversation({ conversationId: live.conversationId, cwd: workspace })
      await new Promise((r) => setTimeout(r, 80))
      expect(fs.existsSync(outsideFile)).toBe(false)
    } finally {
      await h2.close()
      await db2.close()
    }
  })
})
