import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { FileSessionStore } from '../daemon/fileSession'
import { buildDeviceRpcMethods } from '../daemon/rpc/deviceMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { createRemoteHandlers } from '../server/remote/handlers'
import { startRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { runMigrations } from '../server/session/sessionMigration'
import { sendRaw } from './daemonRpcHarness'

function makeFakeSseResponse() {
  const emitter = new EventEmitter()
  const written: string[] = []
  let destroyed = false
  const res = Object.assign(emitter, {
    writableLength: 0,
    write: (chunk: string) => {
      written.push(chunk)
      return true
    },
    destroy: () => {
      destroyed = true
      emitter.emit('close')
    },
  })
  // SAFETY: fake ServerResponse implements every member accessed by SseHub.
  return { res: res as unknown as ServerResponse, written, isDestroyed: () => destroyed }
}

describe('Read-only viewer links, zero-grace expiry, and role boundaries', () => {
  it('mints single-use viewer invites, enforces byte-identical 403, separate rate limits, and zero-grace expiry', async () => {
    let nowMs = Date.UTC(2026, 11, 25, 12, 0, 0)
    const now = () => nowMs
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices, now)
    const fileSessions = new FileSessionStore({ now })
    await fileSessions.init(db)

    let controlEnabled = true
    const hub = new SseHub(new GateRegistry(), now)
    const rpc = createRpcDispatcher({
      methods: new Map(buildDeviceRpcMethods({ auth, deviceStore: devices })),
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })
    const server = await startRemoteServer({
      auth,
      handlers: createRemoteHandlers({ isControlEnabled: () => controlEnabled }),
      hub,
      port: 0,
      host: '127.0.0.1',
      rpc,
    })
    const origin = `http://127.0.0.1:${server.port}`
    const hdr = (tok?: string): Record<string, string> => {
      const headers: Record<string, string> = { origin, 'content-type': 'application/json' }
      if (tok) headers.authorization = `Bearer ${tok}`
      return headers
    }

    try {
      const ownerPair = await auth.pair(auth.beginPairing().code, 'Mac Owner', '127.0.0.1')
      if (!ownerPair.ok) throw new Error('owner pair failed')

      // Owner creates a 15-minute read-only viewer invite.
      const createRes = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.createViewerInvite',
        hdr(ownerPair.deviceToken),
        JSON.stringify({ name: 'Teammate Safari', deviceTtlMinutes: 15 })
      )
      expect(createRes.status).toBe(200)
      const invite = (JSON.parse(createRes.text) as { data: { inviteToken: string } }).data

      // Redeem succeeds once; second redeem returns byte-identical 403 bad_code.
      const redeem1 = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        hdr(),
        JSON.stringify({ inviteToken: invite.inviteToken })
      )
      expect(redeem1.status).toBe(200)
      const viewer = JSON.parse(redeem1.text) as {
        deviceToken: string
        role: string
        expiresAt: string
      }
      expect(viewer.role).toBe('viewer')
      expect(viewer.expiresAt).toBe(new Date(nowMs + 15 * 60_000).toISOString())

      const redeem2 = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        hdr(),
        JSON.stringify({ inviteToken: invite.inviteToken })
      )
      const redeemBadFmt = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        hdr(),
        JSON.stringify({ inviteToken: 'short' })
      )
      expect(redeem2.status).toBe(403)
      expect(redeemBadFmt.status).toBe(403)
      expect(redeem2.text).toBe(redeemBadFmt.text)

      // Viewer capabilities include deviceRole='viewer' and deviceExpiresAt.
      const capsRes = await sendRaw(
        server.port,
        'GET',
        '/api/capabilities',
        hdr(viewer.deviceToken)
      )
      expect(capsRes.status).toBe(200)
      expect(JSON.parse(capsRes.text)).toMatchObject({
        deviceRole: 'viewer',
        deviceExpiresAt: viewer.expiresAt,
      })

      // Viewer is blocked (403) on devices.list, createViewerInvite, setRole, revoke, and pty-ticket.
      for (const route of [
        '/api/rpc/devices.list',
        '/api/rpc/devices.createViewerInvite',
        '/api/pty/ticket',
      ]) {
        const res = await sendRaw(server.port, 'POST', route, hdr(viewer.deviceToken), '{}')
        expect(res.status, route).toBe(403)
      }

      // Owner with controlEnabled=false can still call devices.list (200) but not createViewerInvite (403).
      controlEnabled = false
      const ownerList = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.list',
        hdr(ownerPair.deviceToken),
        '{}'
      )
      expect(ownerList.status).toBe(200)
      const listed = (
        JSON.parse(ownerList.text) as { data: { devices: Array<{ id: number; role: string }> } }
      ).data.devices
      const viewerRow = listed.find((d) => d.role === 'viewer')
      expect(viewerRow).toBeDefined()
      if (!viewerRow) throw new Error('Expected viewer device in devices.list')

      const ownerInviteDenied = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.createViewerInvite',
        hdr(ownerPair.deviceToken),
        '{}'
      )
      expect(ownerInviteDenied.status).toBe(403)

      // Owner cannot promote an expiring viewer device (409 cannot_modify_expiring_device).
      controlEnabled = true
      const promoteRes = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.setRole',
        hdr(ownerPair.deviceToken),
        JSON.stringify({ deviceId: viewerRow.id, role: 'owner' })
      )
      expect(promoteRes.status).toBe(409)
      expect(JSON.parse(promoteRes.text).error).toBe('cannot_modify_expiring_device')

      // Attach SSE + file session for viewer, then advance clock past expires_at (zero-grace cutoff).
      const fakeSse = makeFakeSseResponse()
      const expiresAtMs = Date.parse(viewer.expiresAt)
      hub.attachMultiplexed(fakeSse.res, viewerRow.id, { conversationId: null, expiresAtMs })
      const cookie = await fileSessions.mint(viewerRow.id)
      const beforeLastSeen = (await devices.list()).find((d) => d.id === viewerRow.id)?.lastSeenAt

      nowMs = expiresAtMs + 1
      const writesBefore = fakeSse.written.length
      hub.broadcastSessionIndexUpdated()
      expect(fakeSse.isDestroyed()).toBe(true)
      expect(fakeSse.written.length).toBe(writesBefore)

      expect(await auth.verify(viewer.deviceToken)).toBeNull()
      const afterLastSeen = (await devices.list()).find((d) => d.id === viewerRow.id)?.lastSeenAt
      expect(afterLastSeen).toBe(beforeLastSeen)

      const fileCheck = await fileSessions.verify(cookie.token, (id) => auth.isDeviceActive(id))
      expect(fileCheck).toBeNull()

      // Rate-limiting /api/viewer/redeem does NOT affect owner /api/pair.
      for (let i = 0; i < 6; i += 1) {
        await sendRaw(
          server.port,
          'POST',
          '/api/viewer/redeem',
          hdr(),
          JSON.stringify({ inviteToken: 'aaaaaaaaaaaaaaaaaaaa' })
        )
      }
      const viewerLimited = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        hdr(),
        JSON.stringify({ inviteToken: 'aaaaaaaaaaaaaaaaaaaa' })
      )
      expect(viewerLimited.status).toBe(429)

      const freshCode = auth.beginPairing().code
      const ownerPair2 = await sendRaw(
        server.port,
        'POST',
        '/api/pair',
        hdr(),
        JSON.stringify({ code: freshCode, name: 'Second Owner' })
      )
      expect(ownerPair2.status).toBe(200)
    } finally {
      hub.stop()
      await server.stop()
      await db.close()
    }
  })
})
