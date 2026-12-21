import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDaemonClient, DaemonRpcError } from '../src/lib/daemon/daemonClient'
import { SseParser, type SseFrame } from '../src/lib/daemon/sseStream'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { RemoteAuth } from '../electron/remote/auth'
import { clearPending } from '../electron/remote/extensionUiBridge'
import { GateRegistry } from '../electron/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { SseHub } from '../electron/remote/sse'
import { openPermissionStore } from '../electron/services/permissionStore'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import { createNotificationStore } from '../electron/session/notificationStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { z } from 'zod'

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  clearPending()
  while (closers.length > 0) await closers.pop()?.()
})

async function startTestDaemon() {
  const db = await openNodeSqliteDatabase(':memory:')
  await db.exec('PRAGMA foreign_keys = ON')
  const sessionIndex = await SessionIndexStore.open(db)
  const permissionStore = await openPermissionStore(db, sessionIndex)
  const notificationStore = createNotificationStore(db)
  const registry = new GateRegistry()
  const uiEvents = createDaemonUiEventController(registry)
  const hub = new SseHub(
    registry,
    Date.now,
    () => ({ controlEnabled: true, hasActiveSession: false }),
    undefined,
    undefined,
    {
      subscribeConversationEvents: async (id, listener) => {
        if (id !== 1) return null
        setTimeout(() => {
          listener({ type: 'turn_start', marker: 'pin-1' })
        }, 10)
        return async () => undefined
      },
      getPendingExtensionUiRequests: () => uiEvents.getPendingRequests(),
    }
  )
  uiEvents.bindHub(hub)
  hub.start()
  const fakeHost = {
    egressProxy: { isEnabled: () => false },
    providers: { getProviders: async () => [], getModels: async () => [] },
    resolveExtensionUi: () => true,
  }
  const rpc = buildDaemonRpcDispatcher({
    agentDir: '/tmp/agent-none',
    dataDir: '/tmp/data-none',
    version: '0.11.1',
    sessionIndex,
    permissionStore,
    notificationStore,
    // SAFETY: test double implements only the methods invoked by the tested routes.
    host: fakeHost as unknown as DurableMainHost,
    uiEvents,
    isControlEnabled: () => false,
    onSessionIndexChanged: () => undefined,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    isConversationAuthorized: async () => false,
  })
  const rows: Array<{
    id: number
    name: string
    tokenHash: string
    createdAt: string
    lastSeenAt: string
    revokedAt: string | null
  }> = []
  const store = {
    create: async (name: string, tokenHash: string, now: Date) => {
      const id = rows.length + 1
      rows.push({
        id,
        name,
        tokenHash,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        revokedAt: null,
      })
      return id
    },
    list: async () => rows,
    touch: async () => undefined,
    findActiveByHash: async (hash: string) =>
      rows.find((r) => r.tokenHash === hash && r.revokedAt === null) ?? null,
    revoke: async () => true,
  }
  // SAFETY: fake device store implements every method called by `RemoteAuth`.
  const auth = new RemoteAuth(store as unknown as ConstructorParameters<typeof RemoteAuth>[0])
  const server: RunningRemoteServer = await startRemoteServer({
    auth,
    handlers: {
      health: async () => ({ status: 200, body: { ok: true, version: '0.11.1' } }),
      capabilities: async () => ({
        status: 200,
        body: { controlEnabled: false, hasActiveSession: false, multiSession: true },
      }),
    },
    hub,
    authorizeConversationEvents: async (id) => id === 1,
    rpc,
    port: 0,
    host: '127.0.0.1',
  })
  closers.push(async () => {
    hub.stop()
    uiEvents.clear()
    await server.stop()
    await db.close()
  })
  return { server, auth, hub, uiEvents, fakeHost }
}

describe('SseParser', () => {
  it('handles split frames, CRLF, keepalives, and multi-line data', () => {
    const parser = new SseParser()
    expect(parser.push(': keepalive\r\n\r\nevent: test\r\nda')).toEqual([])
    expect(parser.push('ta: {"ok":true}\r\n\r\n')).toEqual([{ event: 'test', data: { ok: true } }])
  })
})

describe('createDaemonClient against real startRemoteServer + SseHub', () => {
  it('pairs, calls health/capabilities/rpc, maps errors, and fires onUnauthorized on 401', async () => {
    const { server, auth, hub, uiEvents, fakeHost } = await startTestDaemon()
    let token: string | null = null
    const onUnauthorized = vi.fn()
    const baseUrl = `http://127.0.0.1:${server.port}`
    const client = createDaemonClient({
      baseUrl,
      getToken: () => token,
      onUnauthorized,
      fetchImpl: (input, init) => {
        const headers = new Headers(init?.headers)
        if (init?.method === 'POST' && !headers.has('origin')) {
          headers.set('origin', baseUrl)
        }
        return fetch(input, { ...init, headers })
      },
    })

    const pairing = auth.beginPairing()
    const paired = await client.pair(pairing.code, 'Vitest Web')
    expect(paired.deviceToken.length).toBeGreaterThan(10)
    token = paired.deviceToken

    expect(await client.health()).toMatchObject({ ok: true, version: '0.11.1' })
    expect(await client.capabilities()).toMatchObject({ controlEnabled: false, multiSession: true })
    const info = await client.rpc(
      'app.info',
      {},
      z.object({ name: z.string(), version: z.string() })
    )
    expect(info).toEqual({ name: 'OpenPi', version: '0.11.1' })

    await expect(client.rpc('prefs.set', { key: 'x', value: '1' })).rejects.toMatchObject({
      status: 403,
      code: 'remote_control_disabled',
    })
    await expect(client.rpc('nope.method', {})).rejects.toMatchObject({
      status: 501,
      code: 'not_in_allowlist',
    })

    // Global SSE receives control_update, extension_ui_request, and extension_ui_dismissed.
    const globalFrames: SseFrame[] = []
    const stopGlobal = client.openGlobalEvents({
      onFrame: (frame) => globalFrames.push(frame),
    })
    await vi.waitFor(() => {
      expect(globalFrames.some((f) => f.event === 'control_update')).toBe(true)
    })
    uiEvents.handleRuntimeMessage(
      {
        type: 'extension_ui_request',
        request: { id: 'gate:web-1', method: 'confirm', title: 'Run?', message: 'Proceed?' },
      },
      // SAFETY: test double provides `resolveExtensionUi`.
      () => fakeHost as unknown as DurableMainHost
    )
    hub.broadcastExtensionUiDismissed('gate:web-1')
    await vi.waitFor(() => {
      expect(globalFrames.some((f) => f.event === 'extension_ui_request')).toBe(true)
      expect(globalFrames.some((f) => f.event === 'extension_ui_dismissed')).toBe(true)
    })
    stopGlobal()

    // Pinned SSE receives session_event for id=1 and emits not_found for id=999 without retrying.
    const convFrames: SseFrame[] = []
    const stopConv = client.openConversationEvents(1, { onFrame: (f) => convFrames.push(f) })
    await vi.waitFor(() => {
      expect(convFrames.some((f) => f.event === 'session_event')).toBe(true)
    })
    stopConv()

    const missingFrames: SseFrame[] = []
    const stopMissing = client.openConversationEvents(999, {
      onFrame: (f) => missingFrames.push(f),
    })
    await vi.waitFor(() => {
      expect(missingFrames).toEqual([{ event: 'not_found', data: {} }])
    })
    stopMissing()

    token = 'bad-token'
    await expect(client.rpc('app.info', {})).rejects.toBeInstanceOf(DaemonRpcError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })
})
