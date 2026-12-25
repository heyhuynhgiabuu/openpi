import { request as httpRequest } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'

let db: SqliteDatabase
let auth: RemoteAuth
let running: RunningRemoteServer | null = null
let base = ''
let hub: SseHub
const tempDirs: string[] = []

function rawPost(
  targetUrl: string,
  headers: Record<string, string>,
  payload: string
): Promise<{ status: number; body: string; connection: string | undefined }> {
  const url = new URL(targetUrl)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: { ...headers, 'content-length': Buffer.byteLength(payload) },
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += chunk.toString('utf8')
        })
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body,
            connection: res.headers.connection,
          })
        )
      }
    )
    req.on('error', reject)
    req.end(payload)
  })
}

async function pairDevice(origin = base): Promise<string> {
  const { code } = auth.beginPairing()
  const res = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ code, name: 'Test Device' }),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { deviceToken: string }).deviceToken
}

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  const store = await RemoteDeviceStore.open(db)
  auth = new RemoteAuth(store)
  const registry = new GateRegistry()
  hub = new SseHub(registry, Date.now, undefined, undefined, async (convId, listener) => {
    listener({ type: 'view_reset', snapshot: { conversationId: convId } } as never)
    return async () => undefined
  })
  hub.start()
  running = await startRemoteServer({
    auth,
    handlers: {
      health: async () => ({ ok: true }),
    },
    rpc: {
      isControlEnabled: () => true,
      getMethodMeta: (method) =>
        method === 'test.ping' ? { access: 'mutate', maxBodyBytes: 64 * 1024 } : null,
      dispatch: async (method) =>
        method === 'test.ping'
          ? { status: 200, body: { ok: true, data: { ok: true } } }
          : { status: 501, body: { error: 'not_in_allowlist' } },
    },
    port: 0,
    host: '127.0.0.1',
    allowedOrigins: ['https://openpi.example'],
    trustProxy: true,
    authorizeConversationEvents: (id) => id === 7,
    hub,
  })
  base = `http://127.0.0.1:${running.port}`
})

afterEach(async () => {
  hub.stop()
  await running?.stop()
  running = null
  await db.close()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('remote/server hardening (Slice 1B)', () => {
  it('returns 401 with connection: close BEFORE parsing oversized unauthenticated POST bodies', async () => {
    const big = JSON.stringify({ blob: 'x'.repeat(90 * 1024) })
    const res = await rawPost(
      `${base}/api/rpc/test.ping`,
      { 'content-type': 'application/json', origin: 'https://evil.example' },
      big
    )
    expect(res.status).toBe(401)
    expect(res.connection).toBe('close')
    expect(JSON.parse(res.body)).toEqual({ error: 'unauthorized' })
  })

  it('accepts configured HTTPS allowedOrigin and trustProxy proto, rejects spoofed Origin with close', async () => {
    const token = await pairDevice('https://openpi.example')
    const ok = await fetch(`${base}/api/rpc/test.ping`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://openpi.example',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    })
    expect(ok.status).toBe(200)

    const bad = await rawPost(
      `${base}/api/rpc/test.ping`,
      {
        'content-type': 'application/json',
        origin: 'https://evil.example',
        authorization: `Bearer ${token}`,
      },
      JSON.stringify({})
    )
    expect(bad.status).toBe(403)
    expect(bad.connection).toBe('close')
  })

  it('isolates pinned /api/v1/events?conv=7&scope=conv streams and checks authz before 200', async () => {
    const token = await pairDevice()
    const badId = await fetch(`${base}/api/v1/events?conv=abc&scope=conv`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(badId.status).toBe(400)
    const unauthConv = await fetch(`${base}/api/v1/events?conv=99&scope=conv`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(unauthConv.status).toBe(404)

    const ac = new AbortController()
    const streamRes = await fetch(`${base}/api/v1/events?conv=7&scope=conv`, {
      headers: { authorization: `Bearer ${token}` },
      signal: ac.signal,
    })
    expect(streamRes.status).toBe(200)
    const reader = streamRes.body?.getReader()
    expect(reader).toBeDefined()
    if (!reader) return

    // Emit global event -> pinned conversation client must NOT receive it.
    hub.onSessionEvent({ type: 'agent_start' })
    hub.refreshViewSubscriptions()

    const decoder = new TextDecoder()
    let collected = ''
    for (let i = 0; i < 4; i += 1) {
      const chunk = await reader.read()
      if (chunk.done) break
      collected += decoder.decode(chunk.value, { stream: true })
      if (collected.includes('event: view_patch')) break
    }
    ac.abort()
    expect(collected).toContain('event: view_patch')
    expect(collected).toContain('"conversationId":7')
    expect(collected).not.toContain('event: agent_start')
  })

  it('supports Unix domain socket listening with 0600 permissions on POSIX', async () => {
    if (process.platform === 'win32') return
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-u-'))
    tempDirs.push(dir)
    const socketPath = path.join(dir, 'd.sock')
    const unixServer = await startRemoteServer({
      auth,
      handlers: { health: async () => ({ ok: true }) },
      port: 0,
      socketPath,
    })
    try {
      expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600)
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({ socketPath, path: '/api/health', method: 'GET' }, (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        })
        req.on('error', reject)
        req.end()
      })
      expect(status).toBe(401)
    } finally {
      await unixServer.stop()
      expect(fs.existsSync(socketPath)).toBe(false)
    }
  })

  it('refuses to overwrite an existing regular file when socketPath points to it', async () => {
    if (process.platform === 'win32') return
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-f-'))
    tempDirs.push(dir)
    const regularFile = path.join(dir, 'not-a-socket')
    fs.writeFileSync(regularFile, 'keep-me')
    await expect(
      startRemoteServer({
        auth,
        handlers: {},
        port: 0,
        socketPath: regularFile,
      })
    ).rejects.toThrow(/non-socket/)
    expect(fs.readFileSync(regularFile, 'utf8')).toBe('keep-me')
  })

  it('refuses to steal a Unix socket path that another live server is listening on', async () => {
    if (process.platform === 'win32') return
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-l-'))
    tempDirs.push(dir)
    const socketPath = path.join(dir, 'live.sock')
    const first = await startRemoteServer({ auth, handlers: {}, port: 0, socketPath })
    try {
      await expect(startRemoteServer({ auth, handlers: {}, port: 0, socketPath })).rejects.toThrow(
        /already in use/
      )
      expect(fs.existsSync(`${socketPath}.lock`)).toBe(false)
    } finally {
      await first.stop()
    }
  })

  it('rejects DNS-rebinding Host + matching Origin on loopback POST /api/pair and GET /api/health', async () => {
    const directServer = await startRemoteServer({
      auth,
      handlers: { health: async () => ({ ok: true }) },
      port: 0,
      host: '127.0.0.1',
    })
    try {
      const directBase = `http://127.0.0.1:${directServer.port}`
      const badHost = `attacker.example:${directServer.port}`
      const pairRes = await rawPost(
        `${directBase}/api/pair`,
        { host: badHost, origin: `http://${badHost}`, 'content-type': 'application/json' },
        JSON.stringify({ code: '123456', name: 'Evil' })
      )
      expect(pairRes.status).toBe(403)
      expect(JSON.parse(pairRes.body)).toEqual({ error: 'forbidden_origin' })

      const { code } = auth.beginPairing()
      const okPair = await fetch(`${directBase}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: directBase },
        body: JSON.stringify({ code, name: 'Loopback' }),
      })
      expect(okPair.status).toBe(200)
      const { deviceToken } = (await okPair.json()) as { deviceToken: string }

      const healthRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port: directServer.port,
            path: '/api/health',
            headers: { host: badHost, authorization: `Bearer ${deviceToken}` },
          },
          (res) => {
            let body = ''
            res.on('data', (chunk) => (body += chunk.toString('utf8')))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
          }
        )
        req.on('error', reject)
        req.end()
      })
      expect(healthRes.status).toBe(403)
      expect(JSON.parse(healthRes.body)).toEqual({ error: 'forbidden_host' })
    } finally {
      await directServer.stop()
    }
  })
})
