import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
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
  const res = Object.assign(emitter, {
    writableLength: 0,
    write: (chunk: string) => {
      written.push(chunk)
      return true
    },
    destroy: () => {
      emitter.emit('close')
    },
  })
  // SAFETY: fake ServerResponse implements every member accessed by SseHub.
  return { res: res as unknown as ServerResponse, written }
}

describe('Viewer invite proxy rate-limit isolation and live role-change push', () => {
  it('isolates viewer redeem rate limits by cf-connecting-ip when trustProxy is true and protects valid 192-bit invites from global miss floods', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices)
    const hub = new SseHub(new GateRegistry())
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildDeviceRpcMethods({
          auth,
          deviceStore: devices,
          hub,
          isControlEnabled: () => true,
        })
      ),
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
      const op = await auth.pair(auth.beginPairing().code, 'iPhone', '127.0.0.1')
      if (!owner.ok || !op.ok) throw new Error('pair failed')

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

      // devices.setRole pushes targeted control_update with updated deviceRole to that device's SSE stream.
      const fakeSse = makeFakeSseResponse()
      hub.attachMultiplexed(fakeSse.res, op.device.id, { conversationId: null })
      const setRoleRes = await sendRaw(
        server.port,
        'POST',
        '/api/rpc/devices.setRole',
        mkHdr('203.0.113.10', owner.deviceToken),
        JSON.stringify({ deviceId: op.device.id, role: 'viewer' })
      )
      expect(setRoleRes.status).toBe(200)
      expect(
        fakeSse.written.some(
          (f) => f.includes('event: control_update') && f.includes('"deviceRole":"viewer"')
        )
      ).toBe(true)
    } finally {
      hub.stop()
      await server.stop()
      await db.close()
    }
  })
})
