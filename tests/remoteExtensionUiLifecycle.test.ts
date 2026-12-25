import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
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
  withdrawFromPromptEnd,
} from '../server/remote/extensionUiBridge'
import { GateRegistry, type OpenedGate } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../src/lib/extensionUiTypes'

const confirmRequest: ExtensionUiRequest = {
  id: 'lifecycle-1',
  method: 'confirm',
  title: 'Allow write?',
  message: 'outside.covers overwrite',
}

function bridgeHarness() {
  const registry = new GateRegistry()
  const relays: ExtensionUiResponse[] = []
  const opened: OpenedGate[] = []
  const bridged = interceptExtensionUi({
    request: confirmRequest,
    openGate: (gate) => {
      const openedGate = registry.open({ kind: 'confirm', ...gate })
      opened.push(openedGate)
      return openedGate
    },
    settle: (gate, approved) => registry.settleLocally(gate.gate.id, { approved, via: 'desktop' }),
    withdraw: (gate) => registry.withdraw(gate.gate.id),
    relay: (response) => relays.push(response),
  })
  return { bridged, registry, relays, opened }
}

afterEach(() => clearPending())

describe('extension prompt lifecycle', () => {
  it('withdraws a prompt-ended gate and rejects stale answers', async () => {
    const { bridged, registry, opened, relays } = bridgeHarness()
    expect(bridged).toBe(true)
    const gate = opened[0]
    if (!gate) throw new Error('expected a bridged gate')

    expect(withdrawFromPromptEnd(confirmRequest.id)).toBe(true)
    expect(pendingIds()).toEqual([])
    expect(relays).toEqual([{ id: confirmRequest.id, cancelled: true }])
    await expect(gate.wait()).resolves.toEqual({ expired: true })
    expect(registry.resolveRemotely(gate.gate.id, gate.gateToken, { approved: true })).toEqual({
      ok: false,
      reason: 'already_resolved',
    })
    expect(resolveFromRenderer({ id: confirmRequest.id, confirmed: true })).toBe('drop')
    expect(relays).toHaveLength(1)
  })

  it('does nothing for an unknown prompt id', () => {
    const { bridged, registry } = bridgeHarness()
    expect(bridged).toBe(true)
    expect(withdrawFromPromptEnd('other-id')).toBe(false)
    expect(pendingIds()).toEqual([confirmRequest.id])
    expect(registry.listPending()).toHaveLength(1)
  })
})

describe('shipped prompt lifecycle and control_update broadcast', () => {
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

  it('withdraws the cached gate on ui_prompt_end and returns 409 to a late approval', async () => {
    uiEvents.handleRuntimeMessage(
      { type: 'extension_ui_request', request: confirmRequest },
      () => host
    )
    expect(uiEvents.getPendingRequests()).toHaveLength(1)

    uiEvents.handleRuntimeMessage(
      { type: 'session_event', event: { type: 'ui_prompt_end', id: confirmRequest.id } },
      () => host
    )
    await vi.waitFor(() => expect(relays).toEqual([{ id: confirmRequest.id, cancelled: true }]))
    expect(uiEvents.getPendingRequests()).toEqual([])

    const late = await fetch(`${base}/api/rpc/gates.resolveExtensionUi`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ id: confirmRequest.id, confirmed: true }),
    })
    expect(late.status).toBe(409)
  })

  it('emits control_update on attach and toggle over /api/v1/events', async () => {
    const ac = new AbortController()
    const res = await fetch(`${base}/api/v1/events`, {
      headers: { authorization: `Bearer ${token}` },
      signal: ac.signal,
    })
    const reader = res.body?.getReader()
    if (!reader) throw new Error('expected reader')
    const dec = new TextDecoder()
    let buf = ''
    const waitFor = async (needle: string) => {
      while (!buf.includes(needle)) {
        const chunk = await reader.read()
        if (chunk.done) break
        buf += dec.decode(chunk.value, { stream: true })
      }
    }
    await waitFor('"controlEnabled":false')
    controlEnabled = true
    hub.broadcastControl({ controlEnabled, hasActiveSession: false })
    await waitFor('"controlEnabled":true')
    expect(buf).toContain('event: control_update')
    ac.abort()
  })
})
