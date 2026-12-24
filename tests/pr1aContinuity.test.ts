import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { FileSessionStore } from '../daemon/fileSession'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildDeviceRpcMethods } from '../daemon/rpc/deviceMethods'
import { defineRpcMethod } from '../daemon/rpc/types'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { createRemoteHandlers } from '../server/remote/handlers'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { SseRingBuffer } from '../server/remote/sseRingBuffer'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'

let activeDb: UnifiedDatabase | null = null
let activeServer: RunningRemoteServer | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeServer?.stop()
  activeServer = null
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

async function setupAuth() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-')))
  tempDirs.push(root)
  activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
  const store = await RemoteDeviceStore.open(activeDb.db)
  const auth = new RemoteAuth(store)
  const pair = async (name: string) => {
    const { code } = auth.beginPairing()
    const res = await auth.pair(code, name, '127.0.0.1')
    if (!res.ok) throw new Error('pair failed')
    return res
  }
  return { db: activeDb.db, store, auth, pair }
}

describe('PR 1a device roles, HTTP enforcement, and role-change guards', () => {
  it('enforces read/gate/mutate/admin matrix, monitoring-mode gates, ticket mint, and last-owner guard', async () => {
    const { store, auth, pair } = await setupAuth()
    const owner = await pair('owner-mac')
    const operator = await pair('op-phone')
    const viewer = await pair('viewer-tablet')
    const roleEvents: Array<{ id: number; role: string }> = []
    auth.onRoleChange((id, role) => roleEvents.push({ id, role }))

    let controlEnabled = false
    const methods = new Map([
      ...buildDeviceRpcMethods({ auth, deviceStore: store }),
      ...(['read', 'gate', 'mutate'] as const).map(
        (access) =>
          [
            `test.${access}`,
            defineRpcMethod({
              access,
              maxBodyBytes: 1024,
              schema: z.object({}).strict(),
              handler: () => ({ ok: true }),
            }),
          ] as const
      ),
    ])
    const rpc = createRpcDispatcher({
      methods,
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })

    // Demote operator and viewer first, then confirm the last active owner cannot be demoted.
    expect(await auth.setDeviceRole(operator.device.id, 'operator')).toBe('ok')
    expect(await auth.setDeviceRole(viewer.device.id, 'viewer')).toBe('ok')
    expect(await auth.setDeviceRole(owner.device.id, 'viewer')).toBe('last_owner')
    expect(roleEvents).toEqual([
      { id: operator.device.id, role: 'operator' },
      { id: viewer.device.id, role: 'viewer' },
    ])

    const registry = new GateRegistry()
    const hub = new SseHub(registry)
    hub.start()
    const handlers = createRemoteHandlers({
      auth: {
        getAgentDir: () => tempDirs[0] ?? '',
        getSessionState: () => null,
        getSessionIndex: () => null,
        activeWorkspacePath: () => null,
      },
      sessionIndex: () => null,
      registry,
      conversationControl: {
        isControlEnabled: () => controlEnabled,
        isAuthorized: () => true,
        submit: async () => ({ ok: true }),
        abort: async () => undefined,
      },
    })
    activeServer = await startRemoteServer({
      auth,
      handlers,
      rpc,
      hub,
      port: 0,
      host: '127.0.0.1',
      allowedOrigins: ['http://127.0.0.1'],
      ticketRoutes: {
        mintPtyTicket: async () => ({ status: 200, body: { ok: true } }),
        mintUploadTicket: async () => ({ status: 200, body: { ok: true } }),
        handleUploadPut: async (_t, _req, res) => {
          res.writeHead(200)
          res.end()
        },
        mintAttachmentTicket: async () => ({ status: 200, body: { ok: true } }),
      },
    })
    const base = `http://127.0.0.1:${activeServer.port}`
    const post = (p: string, token: string, body: unknown = {}) =>
      fetch(`${base}${p}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          origin: 'http://127.0.0.1',
        },
        body: JSON.stringify(body),
      })

    // controlEnabled = false: monitoring-mode gates work for owner/operator, blocked for viewer.
    expect((await post('/api/rpc/test.read', viewer.deviceToken)).status).toBe(200)
    expect((await post('/api/rpc/test.gate', viewer.deviceToken)).status).toBe(403)
    expect((await post('/api/rpc/test.gate', operator.deviceToken)).status).toBe(200)
    expect((await post('/api/rpc/test.gate', owner.deviceToken)).status).toBe(200)
    expect((await post('/api/rpc/test.mutate', owner.deviceToken)).status).toBe(403)

    // controlEnabled = true: operator can mutate but NOT admin; viewer blocked on tickets & REST.
    controlEnabled = true
    expect((await post('/api/rpc/test.mutate', operator.deviceToken)).status).toBe(200)
    expect((await post('/api/rpc/test.mutate', viewer.deviceToken)).status).toBe(403)
    expect(
      (
        await post('/api/rpc/devices.setRole', operator.deviceToken, {
          deviceId: viewer.device.id,
          role: 'owner',
        })
      ).status
    ).toBe(403)
    expect((await post('/api/pty/ticket', viewer.deviceToken)).status).toBe(403)
    expect((await post('/api/uploads/ticket', viewer.deviceToken)).status).toBe(403)
    expect((await post('/api/attachments/ticket', viewer.deviceToken)).status).toBe(403)
    expect((await post('/api/pty/ticket', operator.deviceToken)).status).toBe(200)
    expect(
      (
        await post('/api/conversations/1/prompt', viewer.deviceToken, {
          text: 'nope',
          requestId: 'r1',
        })
      ).status
    ).toBe(403)
    expect(
      (await post('/api/gates/missing/approve', viewer.deviceToken, { gateToken: 't' })).status
    ).toBe(403)
    // Owner cannot self-demote via devices.setRole.
    const selfDemote = await post('/api/rpc/devices.setRole', owner.deviceToken, {
      deviceId: owner.device.id,
      role: 'operator',
    })
    expect(selfDemote.status).toBe(409)
    expect(await selfDemote.json()).toEqual({
      error: 'cannot_demote_current_device',
      message: 'Cannot demote the currently authenticated device.',
    })
  })
})

describe('PR 1a SseRingBuffer and persisted FileSessionStore', () => {
  it('replays scoped events, rejects boot mismatch, and triggers resync on overflow', () => {
    const ring = new SseRingBuffer(3)
    const e1 = ring.record({ type: 'session_index_updated', data: { n: 1 } })
    ring.record({ type: 'provider_login_event', data: { secret: 1 }, targetDeviceId: 1 })
    ring.record({ type: 'provider_login_event', data: { secret: 2 }, targetDeviceId: 2 })

    expect(ring.replaySince(null, 1, null)).toEqual({ kind: 'fresh' })
    expect(ring.replaySince('0123456789abcdef:1', 1, null)).toEqual({
      kind: 'resync',
      reason: 'boot_mismatch',
    })
    const dev1 = ring.replaySince(e1.id, 1, null)
    expect(dev1.kind).toBe('replay')
    if (dev1.kind === 'replay') {
      expect(dev1.entries.map((e) => e.targetDeviceId)).toEqual([1])
    }
    ring.record({ type: 'session_index_updated', data: { n: 4 } })
    ring.record({ type: 'session_index_updated', data: { n: 5 } })
    expect(ring.replaySince(e1.id, 1, null)).toEqual({ kind: 'resync', reason: 'overflow' })
  })

  it('persists file sessions across store restart and preserves instant revoke/logout', async () => {
    const { db } = await setupAuth()
    let nowMs = 1_000_000
    const store1 = new FileSessionStore({ db, now: () => nowMs, ttlMs: 60_000 })
    await store1.init()
    const kept = await store1.mintDurable(1)
    const loggedOut = await store1.mintDurable(1)
    await store1.revokeDurable(`coca_file_session=${loggedOut.token}`)
    // Simulate daemon shutdown: clear() empties RAM only, keeping SQLite rows intact.
    store1.clear()

    const store2 = new FileSessionStore({ db, now: () => nowMs + 10_000, ttlMs: 60_000 })
    await store2.init()
    const alwaysActive = vi.fn(async () => true)
    expect(await store2.verify(`coca_file_session=${kept.token}`, alwaysActive)).toBe(1)
    expect(await store2.verify(`coca_file_session=${loggedOut.token}`, alwaysActive)).toBeNull()

    // Revoking device invalidates cookie immediately and deletes DB row.
    const revokedActive = vi.fn(async () => false)
    expect(await store2.verify(`coca_file_session=${kept.token}`, revokedActive)).toBeNull()
    const store3 = new FileSessionStore({ db, now: () => nowMs + 15_000, ttlMs: 60_000 })
    await store3.init()
    expect(await store3.verify(`coca_file_session=${kept.token}`, alwaysActive)).toBeNull()
  })

  it('serves multiplexed /api/v1/events with cursor replay, resync, and conv snapshot', async () => {
    const { auth, pair } = await setupAuth()
    const owner = await pair('mac')
    const registry = new GateRegistry()
    const subscribedConvs: number[] = []
    const hub = new SseHub(registry, Date.now, undefined, undefined, async (convId) => {
      subscribedConvs.push(convId)
      return async () => undefined
    })
    hub.start()
    activeServer = await startRemoteServer({
      auth,
      handlers: {},
      hub,
      authorizeConversationEvents: (id) => id === 7,
      port: 0,
      host: '127.0.0.1',
    })
    const base = `http://127.0.0.1:${activeServer.port}`
    const readChunk = async (urlPath: string, extraHeaders: Record<string, string> = {}) => {
      const ac = new AbortController()
      const res = await fetch(`${base}${urlPath}`, {
        headers: { authorization: `Bearer ${owner.deviceToken}`, ...extraHeaders },
        signal: ac.signal,
      })
      expect(res.status).toBe(200)
      const reader = res.body?.getReader()
      let out = ''
      if (reader) {
        const dec = new TextDecoder()
        const first = await reader.read()
        if (first.value) out += dec.decode(first.value, { stream: true })
        await new Promise((r) => setTimeout(r, 20))
        if (!out.includes('resync') && !out.includes('permissions_changed')) {
          const second = await reader.read()
          if (second.value) out += dec.decode(second.value, { stream: true })
        }
      }
      ac.abort()
      return out
    }

    // Mismatched bootId cursor triggers resync frame carrying a fresh bootId:latestSeq id.
    const resyncOut = await readChunk('/api/v1/events?cursor=0123456789abcdef:99')
    expect(resyncOut).toContain('event: resync')
    expect(resyncOut).toContain('boot_mismatch')

    // Broadcast a global event, extract its id, reconnect with ?conv=7 + Last-Event-ID.
    hub.broadcastPermissionsChanged()
    const match = resyncOut.match(/id: ([a-f0-9]{16}:\d+)/)
    expect(match).not.toBeNull()
    const replayed = await readChunk('/api/v1/events?conv=7', {
      'last-event-id': match?.[1] ?? '',
    })
    expect(replayed).toContain('event: permissions_changed')
    expect(subscribedConvs).toContain(7)
    expect(
      (
        await fetch(`${base}/api/v1/events?conv=999`, {
          headers: { authorization: `Bearer ${owner.deviceToken}` },
        })
      ).status
    ).toBe(404)
  })
})
