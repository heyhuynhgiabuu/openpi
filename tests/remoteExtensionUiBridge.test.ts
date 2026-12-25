/**
 * remoteExtensionUiBridge.test.ts — bridge unit tests and shipped HTTP path
 * over `gates.resolveExtensionUi` RPC (`DaemonUiEventController` + `GateRegistry`).
 */
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { defineRpcMethod } from '../daemon/rpc/types'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import {
  clearPending,
  interceptExtensionUi,
  pendingIds,
  resolveFromRenderer,
} from '../server/remote/extensionUiBridge'
import { GateRegistry, type OpenedGate } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import {
  PREAPPLY_REVIEW_MARKER,
  type ExtensionUiRequest,
  type ExtensionUiResponse,
} from '../src/lib/extensionUiTypes'
import { z } from 'zod'

const confirmRequest: ExtensionUiRequest = {
  id: 'r1',
  method: 'confirm',
  title: 'Allow write?',
  message: 'outside.covers overwrite',
}

const preapplyRequest: ExtensionUiRequest = {
  id: 'r2',
  method: 'preapply_review',
  title: 'Review: a.ts',
  review: {
    path: 'a.ts',
    summary: '2 hunks',
    hunks: [
      { diff: '-a\n+b', removed: 1, added: 1 },
      { diff: '+b2\n+b3', removed: 0, added: 2 },
    ],
  },
}

const markedInputRequest: ExtensionUiRequest = {
  id: 'r3',
  method: 'input',
  title: 'Review: b.ts',
  placeholder:
    PREAPPLY_REVIEW_MARKER +
    JSON.stringify({
      path: 'b.ts',
      summary: '1 hunk',
      hunks: [{ diff: '-old\n+new', removed: 2, added: 1 }],
    }),
}

const askRequest: ExtensionUiRequest = {
  id: 'gate:ask-1',
  method: 'ask_question',
  title: 'Which approach?',
  questions: [
    { question: 'Which approach?', options: ['(Recommended) Reuse routes', 'Add new'] },
    { question: 'Platforms?', options: ['macOS', 'Linux'], isMultiSelect: true },
  ],
}

function harness(enabled: boolean) {
  const registry = new GateRegistry()
  const relays: ExtensionUiResponse[] = []
  const opened: OpenedGate[] = []
  const intercept = (request: ExtensionUiRequest): boolean =>
    interceptExtensionUi({
      request,
      openGate: (gate) => {
        if (!enabled) return null
        const openedGate = registry.open({ kind: 'confirm', ...gate })
        opened.push(openedGate)
        return openedGate
      },
      settle: (gate, approved) =>
        registry.settleLocally(gate.gate.id, { approved, via: 'desktop' }),
      withdraw: (gate) => registry.withdraw(gate.gate.id),
      relay: (response) => relays.push(response),
    })
  return { registry, relays, opened, intercept }
}

afterEach(() => clearPending())

describe('intercept rules', () => {
  it('bridges confirm, preapply_review, and marked inputs; passes the rest', () => {
    const { intercept } = harness(true)
    expect(intercept(confirmRequest)).toBe(true)
    expect(intercept(preapplyRequest)).toBe(true)
    expect(intercept(markedInputRequest)).toBe(true)
    expect(intercept({ id: 'r4', method: 'input', title: 'plain' })).toBe(false)
    expect(intercept({ id: 'r5', method: 'select', title: 'pick', options: ['a'] })).toBe(false)
    expect(pendingIds()).toEqual(['r1', 'r2', 'r3'])
  })

  it('does not bridge when remote is off', () => {
    const { intercept, relays } = harness(false)
    expect(intercept(confirmRequest)).toBe(false)
    expect(resolveFromRenderer({ id: 'r1', confirmed: true })).toBe('relay')
    expect(relays).toEqual([])
  })
})

describe('settlement races', () => {
  it('renderer first: relay verbatim, gate tombstoned', () => {
    const { registry, intercept } = harness(true)
    intercept(confirmRequest)
    expect(resolveFromRenderer({ id: 'r1', confirmed: true })).toBe('relay')
    expect(registry.resolveRemotely('r1', 'x'.repeat(24), { approved: true })).toEqual({
      ok: false,
      reason: 'unknown_gate',
    })
  })

  it('relays cancelled:true when the gate expires unanswered', async () => {
    vi.useFakeTimers()
    try {
      const { relays, intercept } = harness(true)
      intercept({ id: 'r9', method: 'confirm', title: 't', timeout: 1000 })
      await vi.advanceTimersByTimeAsync(1010)
      expect(relays).toEqual([{ id: 'r9', cancelled: true }])
      expect(pendingIds()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('remote first: relay carries remote decision; stale renderer answer drops', async () => {
    const { registry, opened, relays, intercept } = harness(true)
    intercept(confirmRequest)
    const gate = opened[0]
    if (!gate) throw new Error('expected gate')
    expect(registry.resolveRemotely(gate.gate.id, gate.gateToken, { approved: true })).toEqual({
      ok: true,
      outcome: { approved: true, via: 'remote' },
    })
    await vi.waitFor(() => expect(relays).toEqual([{ id: 'r1', confirmed: true }]))
    expect(resolveFromRenderer({ id: 'r1', confirmed: true })).toBe('drop')
    expect(relays).toHaveLength(1)
  })

  it('desktop first: remote replay answers already_resolved', () => {
    const { registry, opened, intercept } = harness(true)
    intercept(confirmRequest)
    const gate = opened[0]
    if (!gate) throw new Error('expected gate')
    expect(resolveFromRenderer({ id: 'r1', confirmed: false })).toBe('relay')
    expect(registry.resolveRemotely(gate.gate.id, gate.gateToken, { approved: true })).toEqual({
      ok: false,
      reason: 'already_resolved',
    })
  })
})

describe('shipped path over gates.resolveExtensionUi RPC', () => {
  let db: SqliteDatabase
  let server: RunningRemoteServer
  let hub: SseHub
  let uiEvents: ReturnType<typeof createDaemonUiEventController>
  let relays: ExtensionUiResponse[]
  let controlEnabled = false
  let base = ''
  let token = ''
  let host: DurableMainHost

  beforeEach(async () => {
    controlEnabled = false
    relays = []
    db = await openNodeSqliteDatabase(':memory:')
    const auth = new RemoteAuth(await RemoteDeviceStore.open(db))
    const registry = new GateRegistry()
    uiEvents = createDaemonUiEventController(registry)
    hub = new SseHub(registry, Date.now, () => ({ controlEnabled, hasActiveSession: false }))
    uiEvents.bindHub(hub)
    hub.start()
    host = {
      resolveExtensionUi: (response: ExtensionUiResponse) => {
        relays.push(response)
        return true
      },
    } as unknown as DurableMainHost
    const rpc = createRpcDispatcher({
      methods: new Map([
        [
          'gates.resolveExtensionUi',
          defineRpcMethod({
            access: 'gate',
            maxBodyBytes: 64 * 1024,
            schema: z.unknown(),
            handler: (raw) =>
              uiEvents.resolveWebExtensionUi(raw, { controlEnabled, resolveHost: () => host }),
          }),
        ],
      ]),
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })
    server = await startRemoteServer({ auth, handlers: {}, rpc, hub, port: 0, host: '127.0.0.1' })
    base = `http://127.0.0.1:${server.port}`
    const { code } = auth.beginPairing()
    const pairRes = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ code, name: 'phone' }),
    })
    token = ((await pairRes.json()) as { deviceToken: string }).deviceToken
  })

  afterEach(async () => {
    uiEvents.clear()
    hub.stop()
    await server.stop()
    await db.close()
  })

  const emit = (request: ExtensionUiRequest) =>
    uiEvents.handleRuntimeMessage({ type: 'extension_ui_request', request }, () => host)
  const resolve = (body: unknown) =>
    fetch(`${base}/api/rpc/gates.resolveExtensionUi`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })

  it('approves preapply_review hunks, marked inputs, and denies confirms; rejects stale replays with 409', async () => {
    emit(preapplyRequest)
    expect((await resolve({ id: 'r2', approved: [0, 1], remember: false })).status).toBe(200)
    expect(relays[0]).toEqual({ id: 'r2', approved: [0, 1], remember: false })
    expect((await resolve({ id: 'r2', approved: [1] })).status).toBe(409)

    emit(markedInputRequest)
    expect((await resolve({ id: 'r3', value: JSON.stringify({ approved: [0] }) })).status).toBe(200)
    expect(relays[1]?.value).toBe(JSON.stringify({ approved: [0], remember: false }))

    emit(confirmRequest)
    expect((await resolve({ id: 'r1', confirmed: false })).status).toBe(200)
    expect(relays[2]).toEqual({ id: 'r1', confirmed: false })
  })

  it('enforces ask_question controlEnabled guard for free-text other and handles cancel/deny', async () => {
    emit(askRequest)
    const blocked = await resolve({
      id: askRequest.id,
      value: JSON.stringify({ answers: [{ questionIndex: 0, selected: [], other: 'private' }] }),
    })
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toEqual({ error: 'remote_control_disabled' })

    const okOptions = await resolve({
      id: askRequest.id,
      value: JSON.stringify({
        answers: [
          { questionIndex: 0, selected: ['(Recommended) Reuse routes'] },
          { questionIndex: 1, selected: [], skipped: true },
        ],
      }),
    })
    expect(okOptions.status).toBe(200)
    expect((await resolve({ id: askRequest.id, cancelled: true })).status).toBe(409)

    emit({ ...askRequest, id: 'gate:ask-2' })
    expect((await resolve({ id: 'gate:ask-2', cancelled: true })).status).toBe(200)
    expect(relays.at(-1)).toEqual({ id: 'gate:ask-2', cancelled: true })

    controlEnabled = true
    emit({ ...askRequest, id: 'gate:ask-3' })
    const allowedOther = await resolve({
      id: 'gate:ask-3',
      value: JSON.stringify({ answers: [{ questionIndex: 0, selected: [], other: 'custom' }] }),
    })
    expect(allowedOther.status).toBe(200)
  })
})
