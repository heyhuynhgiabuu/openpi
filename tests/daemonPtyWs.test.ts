import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import type WsClient from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'

const nodeRequire = createRequire(import.meta.url)
const WebSocket = nodeRequire('ws') as typeof WsClient
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { TicketStore } from '../daemon/ticketStore'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { startRemoteServer } from '../electron/remote/server'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function openRawWs(url: string, headers: Record<string, string> = {}) {
  return new Promise<{ ws?: WsClient; status?: number; closeCode?: number }>((resolve) => {
    const ws = new WebSocket(url, { headers })
    let done = false
    const finish = (res: { ws?: WsClient; status?: number; closeCode?: number }) => {
      if (done) return
      done = true
      resolve(res)
    }
    ws.once('open', () => finish({ ws }))
    ws.once('unexpected-response', (_req, res) => {
      res.resume()
      finish({ status: res.statusCode ?? 0 })
    })
    ws.once('error', () => finish({ status: 0 }))
  })
}

async function setupServer(initialControl = true) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-pty-ws-')))
  const dataDir = path.join(root, 'data')
  const wsDir = path.join(root, 'repo')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(wsDir, { recursive: true })

  const db = await openNodeSqliteDatabase(':memory:')
  const deviceStore = await RemoteDeviceStore.open(db)
  const auth = new RemoteAuth(deviceStore)
  const sessionIndex = await SessionIndexStore.open(db)
  await sessionIndex.upsertWorkspace(wsDir)
  let controlEnabled = initialControl

  const interactive = createInteractiveDaemonHandles({
    dataDir,
    auth,
    sessionIndex,
    getDb: () => db,
    isControlEnabled: () => controlEnabled,
  })
  const unsubRevoke = auth.onRevoke((deviceId) => interactive.dropDevice(deviceId))
  const server = await startRemoteServer({
    auth,
    handlers: {},
    port: 0,
    host: '127.0.0.1',
    ticketRoutes: interactive.ticketRoutes,
    upgrade: interactive.handleUpgrade,
  })
  const baseUrl = `http://127.0.0.1:${server.port}`
  const wsBase = `ws://127.0.0.1:${server.port}`

  cleanups.push(async () => {
    unsubRevoke()
    interactive.closeAll()
    await server.stop()
    await db.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const pair = async (name: string) => {
    const { code } = auth.beginPairing()
    const res = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ code, name }),
    })
    const body = (await res.json()) as { deviceToken: string }
    const devices = await deviceStore.list()
    const matched = devices.find((d) => d.name === name)
    return { token: body.deviceToken, deviceId: matched?.id ?? 0 }
  }

  const mint = (token: string, cwd = wsDir) =>
    fetch(`${baseUrl}/api/pty/ticket`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        origin: baseUrl,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ cwd, cols: 80, rows: 24 }),
    })

  return {
    wsDir,
    baseUrl,
    wsBase,
    auth,
    setControl: (next: boolean) => {
      controlEnabled = next
    },
    pair,
    mint,
    interactive,
  }
}

describe('daemon PTY WebSocket & ticket store', () => {
  it('enforces single-use expiry and per-device caps in TicketStore', () => {
    let now = 1_000
    const store = new TicketStore<{ ok: boolean }>({
      ttlMs: 5_000,
      maxPerDevice: 2,
      now: () => now,
    })
    const t1 = store.mint(1, { ok: true })
    const t2 = store.mint(1, { ok: true })
    const t3 = store.mint(1, { ok: true })
    expect(store.consume(t1.ticket)).toBeNull() // evicted by cap=2
    expect(store.consume(t2.ticket)?.deviceId).toBe(1)
    expect(store.consume(t2.ticket)).toBeNull() // single-use
    now += 6_000
    expect(store.consume(t3.ticket)).toBeNull() // expired
  })

  it('rejects bad Origin/Host, duplicate/replayed/missing tickets, control-disabled flip, binary frames, and revokes live WS', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const env = await setupServer(true)
    const dev = await env.pair('pty-test')

    // Missing / duplicate ticket rejected.
    expect((await openRawWs(`${env.wsBase}/api/pty/ws`, { origin: env.baseUrl })).status).toBe(400)
    expect(
      (await openRawWs(`${env.wsBase}/api/pty/ws?ticket=a&ticket=b`, { origin: env.baseUrl }))
        .status
    ).toBe(400)

    // Foreign Origin / bad Host rejected without consuming ticket.
    const t1Res = await env.mint(dev.token)
    expect(t1Res.status).toBe(200)
    const t1 = ((await t1Res.json()) as { ticket: string }).ticket
    expect(
      (await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${t1}`, { origin: 'http://evil.test' }))
        .status
    ).toBe(403)
    expect(
      (
        await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${t1}`, {
          origin: env.baseUrl,
          host: 'attacker.example:1234',
        })
      ).status
    ).toBe(403)

    // Control flipped false between mint and upgrade consumes ticket and rejects with 403.
    env.setControl(false)
    expect((await env.mint(dev.token)).status).toBe(403)
    expect(
      (await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${t1}`, { origin: env.baseUrl })).status
    ).toBe(403)
    env.setControl(true)
    // Replay of t1 fails with 401.
    expect(
      (await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${t1}`, { origin: env.baseUrl })).status
    ).toBe(401)

    // Valid WS echoes command output and handles binary frame rejection (1003).
    const t2 = ((await (await env.mint(dev.token)).json()) as { ticket: string }).ticket
    const conn2 = await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${t2}`, { origin: env.baseUrl })
    expect(conn2.ws).toBeDefined()
    if (!conn2.ws) throw new Error('Expected open WebSocket connection')
    const ws2 = conn2.ws
    let output = ''
    ws2.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string; data?: string }
        if (msg.type === 'data' && msg.data) output += msg.data
      } catch {
        // Ignore.
      }
    })
    ws2.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }))
    const cmd = process.platform === 'win32' ? 'echo OPENPI_PTY_OK\r' : 'echo OPENPI_PTY_$((1+1))\n'
    const expectedOutput = process.platform === 'win32' ? 'OPENPI_PTY_OK' : 'OPENPI_PTY_2'
    ws2.send(JSON.stringify({ type: 'data', data: cmd }))
    await vi.waitFor(() => expect(output).toContain(expectedOutput), { timeout: 8_000 })

    const binClosed = new Promise<number>((resolve) => ws2.once('close', (code) => resolve(code)))
    ws2.send(Buffer.from([1, 2, 3]), { binary: true })
    expect(await binClosed).toBe(1003)

    // Per-device cap (4) and immediate revocation via auth.revokeDevice.
    const liveSockets: WsClient[] = []
    for (let i = 0; i < 4; i += 1) {
      const tk = ((await (await env.mint(dev.token)).json()) as { ticket: string }).ticket
      const c = await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${tk}`, { origin: env.baseUrl })
      expect(c.ws).toBeDefined()
      if (!c.ws) throw new Error('Expected open WebSocket connection')
      liveSockets.push(c.ws)
    }
    const fifthTicket = ((await (await env.mint(dev.token)).json()) as { ticket: string }).ticket
    expect(
      (await openRawWs(`${env.wsBase}/api/pty/ws?ticket=${fifthTicket}`, { origin: env.baseUrl }))
        .status
    ).toBe(429)

    const revokedCloses = liveSockets.map(
      (s) =>
        new Promise<void>((resolve) =>
          s.readyState === s.CLOSED ? resolve() : s.once('close', () => resolve())
        )
    )
    expect(await env.auth.revokeDevice(dev.deviceId)).toBe(true)
    await Promise.all(revokedCloses)

    // Raw tickets never appear in warn logs.
    const logged = warnSpy.mock.calls.flat().join(' ')
    expect(logged).not.toContain(t1)
    expect(logged).not.toContain(t2)
    expect(logged).not.toContain(fifthTicket)
  }, 20_000)
})
