import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { createAesGcmCredentialCipher } from '../daemon/credentialCipher'
import { PushService } from '../daemon/pushService'
import { PushStore } from '../daemon/pushStore'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildPushRpcMethods } from '../daemon/rpc/pushMethods'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer } from '../server/remote/server'
import { runMigrations } from '../server/session/sessionMigration'
import { sendRaw, setupRpcTestServer } from './daemonRpcHarness'

function makeValidSubKeys() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  }
}

describe('Web Push HTTP RPC role isolation & validation', () => {
  it('enforces real HTTP RPC viewer isolation for status, subscribe, and presence while allowing owner with controlEnabled=false', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices)
    const ownerPair = await auth.pair(auth.beginPairing().code, 'Owner', '127.0.0.1')
    const viewerPair = await auth.pair(auth.beginPairing().code, 'Viewer', '127.0.0.1')
    if (!ownerPair.ok || !viewerPair.ok) throw new Error('pairing failed')
    await auth.setDeviceRole(viewerPair.device.id, 'viewer')

    const store = new PushStore(
      db,
      createAesGcmCredentialCipher({ active: { keyId: 'k1', key: crypto.randomBytes(32) } })
    )
    const service = new PushService({
      store,
      vapidSubject: 'https://coca.hbuu.tech',
      isGatePending: () => true,
      sendFn: async () => ({ ok: true, status: 201 }),
    })
    const rpc = createRpcDispatcher({
      methods: new Map(buildPushRpcMethods({ store, service })),
      isControlEnabled: () => false,
      resolveDeviceRole: (id) => devices.getActiveRole(id),
    })
    const server = await startRemoteServer({ auth, handlers: {}, port: 0, host: '127.0.0.1', rpc })
    const origin = `http://127.0.0.1:${server.port}`
    const hdr = (tok: string) => ({
      authorization: `Bearer ${tok}`,
      origin,
      'content-type': 'application/json',
    })

    try {
      // Viewer gets supported:false on push.status and never receives VAPID key.
      const vStatus = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.status',
        hdr(viewerPair.deviceToken),
        '{}'
      )
      expect(vStatus.status).toBe(200)
      expect(JSON.parse(vStatus.text)).toEqual({
        ok: true,
        data: { supported: false, subscribed: false, vapidPublicKey: null, subscriptionCount: 0 },
      })

      // Viewer cannot subscribe (gate access requires owner/operator).
      const keys = makeValidSubKeys()
      const vSub = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.subscribe',
        hdr(viewerPair.deviceToken),
        JSON.stringify({ endpoint: 'https://web.push.apple.com/v1', keys })
      )
      expect(vSub.status).toBe(403)

      // Viewer presence heartbeat over real HTTP RPC must NOT suppress owner push.
      const vPresence = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.presence',
        hdr(viewerPair.deviceToken),
        JSON.stringify({ clientId: 'tab-viewer', visible: true, focused: true })
      )
      expect(vPresence.status).toBe(200)
      expect(service.hasActiveForegroundClient()).toBe(false)

      // Owner presence DOES activate foreground suppression.
      const oPresence = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.presence',
        hdr(ownerPair.deviceToken),
        JSON.stringify({ clientId: 'tab-owner', visible: true, focused: true })
      )
      expect(oPresence.status).toBe(200)
      expect(service.hasActiveForegroundClient()).toBe(true)

      // Owner rejects disallowed endpoint and off-curve P-256 key with 400.
      const badHost = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.subscribe',
        hdr(ownerPair.deviceToken),
        JSON.stringify({ endpoint: 'https://evil.example.com/push', keys })
      )
      expect(badHost.status).toBe(400)

      const offCurve = Buffer.alloc(65, 0xff)
      offCurve[0] = 0x04
      const badKey = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.subscribe',
        hdr(ownerPair.deviceToken),
        JSON.stringify({
          endpoint: 'https://web.push.apple.com/o-bad',
          keys: { p256dh: offCurve.toString('base64url'), auth: keys.auth },
        })
      )
      expect(badKey.status).toBe(400)

      // Owner can subscribe & read status even when controlEnabled=false.
      const oSub = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.subscribe',
        hdr(ownerPair.deviceToken),
        JSON.stringify({ endpoint: 'https://web.push.apple.com/o1', keys })
      )
      expect(oSub.status).toBe(200)

      const oStatus = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.status',
        hdr(ownerPair.deviceToken),
        '{}'
      )
      expect(JSON.parse(oStatus.text)).toMatchObject({
        ok: true,
        data: { supported: true, subscribed: true, subscriptionCount: 1 },
      })

      // Viewer cannot call push.test (403); owner can call push.test even with controlEnabled=false.
      const vTest = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.test',
        hdr(viewerPair.deviceToken),
        '{}'
      )
      expect(vTest.status).toBe(403)

      const oTest = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/push.test',
        hdr(ownerPair.deviceToken),
        '{}'
      )
      expect(oTest.status).toBe(200)
      expect(JSON.parse(oTest.text)).toEqual({
        ok: true,
        data: { sent: 1, failed: 0, lastError: null },
      })
    } finally {
      service.close()
      await server.stop()
      await db.close()
    }
  })
})

describe('/sw.js push-only static serving & CSP contract', () => {
  it('serves /sw.js with no-store, Service-Worker-Allowed, worker-src self, and zero fetch handler', async () => {
    const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8')
    expect(swSource).toContain("addEventListener('push'")
    expect(swSource).toContain("addEventListener('notificationclick'")
    expect(swSource).not.toMatch(/addEventListener\(\s*['"]fetch['"]/)

    const ctx = await setupRpcTestServer({ withWebUi: true })
    try {
      const res = await sendRaw(ctx.server.port, 'GET', '/sw.js', {
        host: `127.0.0.1:${ctx.server.port}`,
      })
      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toBe('application/javascript; charset=utf-8')
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['service-worker-allowed']).toBe('/')
      expect(res.headers['content-security-policy']).toContain("worker-src 'self'")
    } finally {
      await ctx.cleanup()
    }
  })
})
