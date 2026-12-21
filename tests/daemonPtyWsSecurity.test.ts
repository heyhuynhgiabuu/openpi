import net from 'node:net'
import { createRequire } from 'node:module'
import type WsClient from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPty } from '../daemon/ptyManager'
import { PtyWsServer } from '../daemon/ptyWs'
import { startRemoteServer } from '../electron/remote/server'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'

const nodeRequire = createRequire(import.meta.url)
const WebSocket = nodeRequire('ws') as typeof WsClient

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function makeFakePty(): ManagedPty {
  const exitListeners: Array<(code: number) => void> = []
  return {
    write: () => undefined,
    resize: () => undefined,
    pause: () => undefined,
    resume: () => undefined,
    kill: () => {
      for (const cb of exitListeners) cb(0)
    },
    onData: () => () => undefined,
    onExit: (cb) => {
      exitListeners.push(cb)
      return () => undefined
    },
  }
}

function sendMalformedUpgrade(port: number, ticket: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.createConnection(port, '127.0.0.1', () => {
      socket.write(
        `GET /api/pty/ws?ticket=${ticket} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Origin: http://127.0.0.1:${port}\r\n` +
          `Connection: Upgrade\r\n` +
          `Upgrade: websocket\r\n\r\n`
      )
    })
    let data = ''
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8')
    })
    socket.on('end', () => resolve(data))
    socket.on('close', () => resolve(data))
    socket.on('error', () => resolve(data))
  })
}

function openWsStatus(port: number, ticket: string): Promise<{ ws?: WsClient; status: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/pty/ws?ticket=${ticket}`, {
      headers: { origin: `http://127.0.0.1:${port}` },
    })
    let done = false
    const finish = (res: { ws?: WsClient; status: number }) => {
      if (done) return
      done = true
      resolve(res)
    }
    ws.once('open', () => finish({ ws, status: 101 }))
    ws.once('unexpected-response', (_req, res) => {
      res.resume()
      finish({ status: res.statusCode ?? 0 })
    })
    ws.once('error', () => finish({ status: 0 }))
  })
}

describe('PtyWsServer handshake slot-leak and TOCTOU regressions', () => {
  it('releases reserved slots when ws.handleUpgrade aborts malformed handshakes', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    const auth = new RemoteAuth(await RemoteDeviceStore.open(db))
    const ptyWs = new PtyWsServer({
      isControlEnabled: () => true,
      isDeviceActive: async () => true,
      authorizeCwd: async (cwd) => cwd,
      spawnPty: () => makeFakePty(),
    })
    const server = await startRemoteServer({
      auth,
      handlers: {},
      port: 0,
      host: '127.0.0.1',
      upgrade: (req, socket, head, state) => ptyWs.handleUpgrade(req, socket, head, state),
    })
    cleanups.push(async () => {
      ptyWs.closeAll()
      await server.stop()
      await db.close()
    })

    // 5 malformed upgrades with valid tickets must all return 400 and release their slots.
    for (let i = 0; i < 5; i += 1) {
      const { ticket } = ptyWs.mintTicket(1, { cwd: '/repo', cols: 80, rows: 24 })
      const raw = await sendMalformedUpgrade(server.port, ticket)
      expect(raw.startsWith('HTTP/1.1 400')).toBe(true)
    }

    // All 4 per-device PTY slots remain available.
    const live: WsClient[] = []
    for (let i = 0; i < 4; i += 1) {
      const { ticket } = ptyWs.mintTicket(1, { cwd: '/repo', cols: 80, rows: 24 })
      const conn = await openWsStatus(server.port, ticket)
      expect(conn.status).toBe(101)
      if (!conn.ws) throw new Error('Expected open WebSocket')
      live.push(conn.ws)
    }
    for (const ws of live) ws.close()
  })

  it('rejects upgrades when device is revoked or server closes during authorizeCwd', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    const auth = new RemoteAuth(await RemoteDeviceStore.open(db))
    let active = true
    const spawnSpy = vi.fn(() => makeFakePty())
    let onAuthorizeHook: () => void = () => undefined
    const ptyWs = new PtyWsServer({
      isControlEnabled: () => true,
      isDeviceActive: async () => active,
      authorizeCwd: async (cwd) => {
        onAuthorizeHook()
        return cwd
      },
      spawnPty: spawnSpy,
    })
    const server = await startRemoteServer({
      auth,
      handlers: {},
      port: 0,
      host: '127.0.0.1',
      upgrade: (req, socket, head, state) => ptyWs.handleUpgrade(req, socket, head, state),
    })
    cleanups.push(async () => {
      ptyWs.closeAll()
      await server.stop()
      await db.close()
    })

    // Case 1: device revoked during authorizeCwd -> 401, no PTY spawned.
    onAuthorizeHook = () => {
      active = false
    }
    const revokedTicket = ptyWs.mintTicket(1, { cwd: '/repo', cols: 80, rows: 24 }).ticket
    expect((await openWsStatus(server.port, revokedTicket)).status).toBe(401)
    expect(spawnSpy).not.toHaveBeenCalled()

    // Case 2: closeAll() during authorizeCwd -> 503, no PTY spawned.
    active = true
    onAuthorizeHook = () => {
      ptyWs.closeAll()
    }
    const closingTicket = ptyWs.mintTicket(1, { cwd: '/repo', cols: 80, rows: 24 }).ticket
    expect((await openWsStatus(server.port, closingTicket)).status).toBe(503)
    expect(spawnSpy).not.toHaveBeenCalled()
  })
})
