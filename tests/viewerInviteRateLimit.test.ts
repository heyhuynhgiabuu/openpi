import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { FileSessionStore } from '../daemon/fileSession'
import { subscribeDeviceLifecycle } from '../daemon/remoteWiring'
import { buildDeviceRpcMethods } from '../daemon/rpc/deviceMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { createRemoteHandlers } from '../server/remote/handlers'
import { startRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { ViewerInviteRegistry } from '../server/remote/viewerInvites'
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

describe('Viewer invite proxy rate-limit isolation and live role-change push', () => {
  it('isolates viewer redeem rate limits by cf-connecting-ip when trustProxy is true, protects valid invites, and exercises subscribeDeviceLifecycle', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices)
    const fileSessions = new FileSessionStore()
    await fileSessions.init(db)
    const hub = new SseHub(new GateRegistry())
    const unsub = subscribeDeviceLifecycle({
      auth,
      hub,
      fileSessions,
      isControlEnabled: () => true,
      dropInteractiveForDevice: () => undefined,
      dropOperatorOAuth: () => undefined,
    })
    const rpc = createRpcDispatcher({
      methods: new Map(buildDeviceRpcMethods({ auth, deviceStore: devices })),
      isControlEnabled: () => true,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })
    const server = await startRemoteServer({
      auth,
      handlers: createRemoteHandlers({ isControlEnabled: () => true }),
      hub,
      port: 0,
      host: '127.0.0.1',
      trustProxy: true,
      allowedOrigins: ['https://coca.example.test'],
      rpc,
    })
    const mkHdr = (ip: string, tok?: string): Record<string, string> => {
      const h: Record<string, string> = {
        origin: 'https://coca.example.test',
        host: 'coca.example.test',
        'content-type': 'application/json',
        'cf-connecting-ip': ip,
      }
      if (tok) h.authorization = `Bearer ${tok}`
      return h
    }

    try {
      const owner = await auth.pair(auth.beginPairing().code, 'Owner', '127.0.0.1')
      const target = await auth.pair(auth.beginPairing().code, 'iPhone', '127.0.0.1')
      if (!owner.ok || !target.ok) throw new Error('pair failed')

      // Flood 20 garbage tokens across 4 distinct proxied IPs (triggers global miss cap).
      for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4']) {
        for (let i = 0; i < 5; i += 1) {
          await sendRaw(
            server.port,
            'POST',
            '/api/viewer/redeem',
            mkHdr(ip),
            JSON.stringify({ inviteToken: 'aaaaaaaaaaaaaaaaaaaa' })
          )
        }
      }
      // Another garbage probe from a fresh IP hits global 429.
      const blockedProbe = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        mkHdr('203.0.113.99'),
        JSON.stringify({ inviteToken: 'bbbbbbbbbbbbbbbbbbbb' })
      )
      expect(blockedProbe.status).toBe(429)

      // A legitimate 192-bit invite from a clean proxied IP still redeems 200.
      const invite = auth.createViewerInvite({ name: 'Teammate', deviceTtlMinutes: 60 })
      const okRedeem = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        mkHdr('203.0.113.50'),
        JSON.stringify({ inviteToken: invite.inviteToken })
      )
      expect(okRedeem.status).toBe(200)

      // subscribeDeviceLifecycle pushes control_update for operator/owner role changes.
      const fakeSse = makeFakeSseResponse()
      hub.attachMultiplexed(fakeSse.res, target.device.id, { conversationId: null })
      const toOp = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.setRole',
        mkHdr('203.0.113.10', owner.deviceToken),
        JSON.stringify({ deviceId: target.device.id, role: 'operator' })
      )
      expect(toOp.status).toBe(200)
      expect(fakeSse.isDestroyed()).toBe(false)
      expect(
        fakeSse.written.some(
          (f) => f.includes('event: control_update') && f.includes('"deviceRole":"operator"')
        )
      ).toBe(true)

      // Demoting to viewer drops the SSE stream without sending control_update.
      const writesBeforeViewer = fakeSse.written.length
      const toViewer = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.setRole',
        mkHdr('203.0.113.10', owner.deviceToken),
        JSON.stringify({ deviceId: target.device.id, role: 'viewer' })
      )
      expect(toViewer.status).toBe(200)
      expect(fakeSse.isDestroyed()).toBe(true)
      expect(fakeSse.written.length).toBe(writesBeforeViewer)
    } finally {
      unsub()
      hub.stop()
      await server.stop()
      await db.close()
    }
  })

  it('ignores spoofed cf-connecting-ip headers when trustProxy is false', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices)
    const hub = new SseHub(new GateRegistry())
    const server = await startRemoteServer({
      auth,
      handlers: createRemoteHandlers({ isControlEnabled: () => true }),
      hub,
      port: 0,
      host: '127.0.0.1',
      trustProxy: false,
    })
    try {
      const origin = `http://127.0.0.1:${server.port}`
      for (let i = 0; i < 5; i += 1) {
        const res = await sendRaw(
          server.port,
          'POST',
          '/api/viewer/redeem',
          { origin, 'content-type': 'application/json', 'cf-connecting-ip': `198.51.100.${i + 1}` },
          JSON.stringify({ inviteToken: 'aaaaaaaaaaaaaaaaaaaa' })
        )
        expect(res.status).toBe(403)
      }
      // 6th attempt from same socket IP with a different spoofed header still hits per-IP 429.
      const blocked = await sendRaw(
        server.port,
        'POST',
        '/api/viewer/redeem',
        { origin, 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.99' },
        JSON.stringify({ inviteToken: 'aaaaaaaaaaaaaaaaaaaa' })
      )
      expect(blocked.status).toBe(429)
    } finally {
      hub.stop()
      await server.stop()
      await db.close()
    }
  })

  it('bounds stored failed attempts at the global cap while still redeeming valid invites from clean IPs', () => {
    const registry = new ViewerInviteRegistry(() => 1_700_000_000_000)
    const created = registry.create({ name: 'Clean Viewer', deviceTtlMinutes: 60 })

    for (let i = 0; i < 100; i += 1) {
      const res = registry.consume(`bad-token-${i}-0000000000`, `198.51.100.${i}`)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.reason).toBe(i < 20 ? 'bad_code' : 'rate_limited')
      }
    }

    // Stored failure records stay capped at 20 even after 100 rotating-IP misses.
    const internalAttempts = (registry as unknown as { attempts: unknown[] }).attempts
    expect(internalAttempts.length).toBe(20)

    // A valid 192-bit invite from a clean IP still succeeds.
    const valid = registry.consume(created.inviteToken, '203.0.113.77')
    expect(valid.ok).toBe(true)
  })
})
