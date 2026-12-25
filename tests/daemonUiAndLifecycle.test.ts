import type { ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSessionRpcMethods } from '../daemon/rpc/sessionMethods'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { clearPending } from '../server/remote/extensionUiBridge'
import { GateRegistry } from '../server/remote/gates'
import { SseHub } from '../server/remote/sse'
import { BackgroundOpError } from '../server/session/durableBackgroundOps'
import { createStatelessConversationMutations } from '../server/session/durableConversationMutations'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { PREAPPLY_REVIEW_MARKER, type ExtensionUiRequest } from '../src/lib/extensionUiTypes'

afterEach(() => clearPending())

function makeFakeSseResponse(failFirstWrite = false) {
  const emitter = new EventEmitter()
  const chunks: string[] = []
  const destroyed = { value: false }
  const res = Object.assign(emitter, {
    writableLength: 0,
    write(chunk: string) {
      if (failFirstWrite) throw new Error('socket closed')
      chunks.push(chunk)
      return true
    },
    destroy() {
      destroyed.value = true
      emitter.emit('close')
    },
  })
  // SAFETY: fake SSE stream implements only the members `SseHub` uses.
  return { res: res as unknown as ServerResponse, chunks, destroyed }
}

function asHost(partial: Record<string, unknown>): DurableMainHost {
  // SAFETY: test double provides only the host methods exercised by each case.
  return partial as unknown as DurableMainHost
}

function seedRow(
  store: SessionIndexStore,
  id: number,
  rootId: number,
  now: string,
  ownerTaskId?: number
) {
  return store.upsertDurableSession({
    path: `durable://${id}`,
    sessionId: `durable-${id}`,
    cwd: '/repo',
    workspacePath: '/repo',
    title: `S${id}`,
    createdAt: now,
    updatedAt: now,
    durableConversationId: id,
    rootConversationId: rootId,
    ownerTaskId,
    lastModel: 'claude',
    messageCount: 1,
    firstMessage: 'hi',
  })
}

describe('DaemonUiEventController controlEnabled guards, 409/410, and relay failure', () => {
  it('blocks conversation scope, non-option select, remember:true marked input, and keeps gate on async relay failure', async () => {
    const registry = new GateRegistry()
    const uiEvents = createDaemonUiEventController(registry)
    const hub = new SseHub(registry)
    const broadcastSpy = vi.spyOn(hub, 'broadcastExtensionUiDismissed')
    uiEvents.bindHub(hub)
    hub.start()

    let accept = false
    const resolveHost = vi.fn(async () => accept)
    const host = asHost({
      resolveExtensionUi: () => accept,
      resolveExtensionUiAsync: resolveHost,
    })
    const emit = (request: ExtensionUiRequest) =>
      uiEvents.handleRuntimeMessage({ type: 'extension_ui_request', request }, () => host)
    const resolve = (raw: unknown, controlEnabled = false) =>
      uiEvents.resolveWebExtensionUi(raw, { controlEnabled, resolveHost: () => host })

    emit({ id: 'gate:c1', method: 'confirm', title: 'Run?', message: 'Proceed?' })
    expect(
      (await resolve({ id: 'gate:c1', confirmed: true, rememberScope: 'conversation' })).status
    ).toBe(403)
    expect(
      (await resolve({ id: 'gate:c1', confirmed: true, rememberScope: 'always' })).status
    ).toBe(403)

    // Async relay returning false keeps prompt pending without broadcasting dismissal.
    expect((await resolve({ id: 'gate:c1', confirmed: true, rememberScope: 'once' })).status).toBe(
      409
    )
    expect(uiEvents.getPendingRequests().some((r) => r.id === 'gate:c1')).toBe(true)
    expect(broadcastSpy).not.toHaveBeenCalled()

    accept = true
    expect((await resolve({ id: 'gate:c1', confirmed: true, rememberScope: 'once' })).status).toBe(
      200
    )
    expect(broadcastSpy).toHaveBeenCalledWith('gate:c1')

    emit({ id: 'sel-1', method: 'select', title: 'Pick', options: ['A', 'B'] })
    expect((await resolve({ id: 'sel-1', value: 'Z' })).status).toBe(400)
    expect((await resolve({ id: 'sel-1', value: 'A' })).status).toBe(200)
    expect((await resolve({ id: 'sel-1', value: 'B' }, true)).status).toBe(409)

    const review = {
      path: 'a.ts',
      summary: 'edit a',
      hunks: [{ diff: '+x', removed: 0, added: 1 }],
    }
    emit({
      id: 'inp-1',
      method: 'input',
      title: 'Review',
      placeholder: `${PREAPPLY_REVIEW_MARKER}${JSON.stringify(review)}`,
    })
    expect(
      (await resolve({ id: 'inp-1', value: JSON.stringify({ approved: [0], remember: true }) }))
        .status
    ).toBe(403)
    expect((await resolve({ id: 'inp-1', value: JSON.stringify({ approved: [9] }) })).status).toBe(
      400
    )
    expect(
      (await resolve({ id: 'inp-1', value: JSON.stringify({ approved: [0, 0] }) })).status
    ).toBe(200)
    const lastSent = resolveHost.mock.calls.at(-1) as unknown as [{ value?: string }]
    expect(lastSent[0].value).toBe(JSON.stringify({ approved: [0], remember: false }))

    emit({
      id: 'ask-1',
      method: 'ask_question',
      title: 'Choose',
      questions: [{ question: 'Mode?', options: ['Fast', 'Safe'] }],
    })
    expect(
      (
        await resolve({
          id: 'ask-1',
          value: JSON.stringify({
            answers: [{ questionIndex: 0, selected: [], other: 'custom text' }],
          }),
        })
      ).status
    ).toBe(403)
    expect(
      (
        await resolve({
          id: 'ask-1',
          value: JSON.stringify({
            answers: [{ questionIndex: 0, selected: ['Fast'], other: '   ', extra: 'drop' }],
          }),
        })
      ).status
    ).toBe(200)
    const askSent = resolveHost.mock.calls.at(-1) as unknown as [{ value?: string }]
    expect(JSON.parse(askSent[0].value ?? '{}')).toEqual({
      answers: [{ questionIndex: 0, selected: ['Fast'] }],
    })

    const pinned1 = makeFakeSseResponse()
    const pinned2 = makeFakeSseResponse()
    hub.attachConversation(pinned1.res, 1, 7)
    hub.attachConversation(pinned2.res, 1, 8)
    emit({ id: 'exp-1', method: 'select', title: 'Bye', options: ['x'] })
    uiEvents.handleRuntimeMessage(
      { type: 'session_event', event: { type: 'ui_prompt_start', id: 'exp-1', conversationId: 7 } },
      () => host
    )
    uiEvents.handleRuntimeMessage(
      { type: 'session_event', event: { type: 'ui_prompt_end', id: 'exp-1', conversationId: 7 } },
      () => host
    )
    expect(pinned1.chunks.join('')).toContain('ui_prompt_start')
    expect(pinned1.chunks.join('')).toContain('ui_prompt_end')
    expect(pinned2.chunks.join('')).not.toContain('ui_prompt_start')
    expect((await resolve({ id: 'exp-1', value: 'x' }, true)).status).toBe(410)

    const dead = makeFakeSseResponse(true)
    hub.attachMultiplexed(dead.res, 1, { conversationId: null })
    expect(dead.destroyed.value).toBe(true)
    expect(hub.clientCount()).toBe(2)
    hub.stop()
    uiEvents.clear()
  })
})

describe('sessions lifecycle authorization and navigateConversationTree branch upsert', () => {
  it('authorizes root-only archive/delete, cascades aborts to subagents, and upserts navigated branches', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await db.exec('PRAGMA foreign_keys = ON')
    try {
      const sessionIndex = await SessionIndexStore.open(db)
      const now = new Date().toISOString()
      await sessionIndex.upsertWorkspace('/repo')
      await seedRow(sessionIndex, 10, 10, now)
      await seedRow(sessionIndex, 11, 10, now, 99)

      const aborted: number[] = []
      const onNotificationsChanged = vi.fn(async () => undefined)
      const methods = new Map(
        buildSessionRpcMethods({
          dataDir: '/data',
          version: '0.11.1',
          sessionIndex,
          host: asHost({
            abortConversation: async (id: number) => {
              aborted.push(id)
            },
            removeActivity: async () => false,
            restoreActivity: async () => undefined,
            endRemoval: () => undefined,
          }),
          uiEvents: createDaemonUiEventController(new GateRegistry()),
          isControlEnabled: () => true,
          onSessionIndexChanged: () => undefined,
          onNotificationsChanged,
        })
      )
      const del = methods.get('sessions.delete')
      const arch = methods.get('sessions.archive')
      if (!del || !arch) throw new Error('missing lifecycle methods')

      await expect(
        del.handler({ paths: ['durable://9007199254740993'] }, { deviceId: 1 })
      ).rejects.toMatchObject({ status: 400 })
      await expect(del.handler({ paths: ['durable://11'] }, { deviceId: 1 })).rejects.toMatchObject(
        { status: 404 }
      )
      expect(aborted).toEqual([])
      expect(await sessionIndex.markDurableSessionsArchived(['durable://11'], now)).toBe(0)
      expect(await sessionIndex.markDurableSessionsDeleted(['durable://11'], now)).toBe(0)

      await arch.handler({ paths: ['durable://10'] }, { deviceId: 1 })
      expect(aborted.sort((a, b) => a - b)).toEqual([10, 11])
      expect(onNotificationsChanged).toHaveBeenCalledTimes(1)

      aborted.length = 0
      await del.handler({ paths: ['durable://10'] }, { deviceId: 1 })
      expect(aborted.sort((a, b) => a - b)).toEqual([10, 11])
      expect(sessionIndex.isAuthorizedDurableSession('durable://10')).toBe(false)

      await seedRow(sessionIndex, 20, 20, now)
      const admitted: number[] = []
      const fakeHarness = {
        listOpenConversationIds: () => [20],
        openConversation: async () => undefined,
        navigate: async () => ({
          result: { switched: true, leafEntryId: 'e2' },
          activeConversationId: 21,
        }),
        agentState: async () => ({ model: { provider: 'anthropic', modelId: 'claude-3' } }),
        stats: async () => ({ sessionName: 'Branched', messageCount: 2, firstUserText: 'main' }),
      }
      const mutations = createStatelessConversationMutations({
        // SAFETY: fake harness implements only navigation/state/stats methods used in test.
        getHarness: async () =>
          fakeHarness as unknown as Awaited<
            ReturnType<Parameters<typeof createStatelessConversationMutations>[0]['getHarness']>
          >,
        getModelsRuntime: async () => {
          throw new BackgroundOpError(400, 'unused', 'unused')
        },
        getAgentDir: () => '/agent',
        sessionIndex,
        admitConversation: async (id) => {
          admitted.push(id)
          return true
        },
        assertOpen: () => undefined,
      })
      const nav = await mutations.navigateConversationTree(20, 'e1')
      expect(nav.activeConversationId).toBe(21)
      expect(admitted).toEqual([21])
      expect(sessionIndex.isAuthorizedDurableSession('durable://21')).toBe(true)
      expect(sessionIndex.getDurableRootConversationId('durable://21')).toBe(20)
      const oldRow = await db.get<{ is_branch_head: number }>(
        'select is_branch_head from sessions where path = ?',
        'durable://20'
      )
      const headRow = await db.get<{ is_branch_head: number; parent_session_path: string | null }>(
        'select is_branch_head, parent_session_path from sessions where path = ?',
        'durable://21'
      )
      expect(oldRow?.is_branch_head).toBe(0)
      expect(headRow?.is_branch_head).toBe(1)
      expect(headRow?.parent_session_path).toBeNull()
    } finally {
      await db.close()
    }
  })
})
