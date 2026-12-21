import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type WsClient from 'ws'
import type { WebSocketServer as WsServer } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parseDaemonAttachTarget,
  parseElectronStartupMode,
} from '../electron/services/daemonAttachConfig'
import { startDaemonAttachProxy } from '../electron/services/daemonAttachProxy'

const nodeRequire = createRequire(import.meta.url)
const wsMod = nodeRequire('ws') as {
  default?: typeof WsClient
  WebSocketServer: typeof WsServer
}
const WebSocket = (wsMod.default ?? (wsMod as unknown as typeof WsClient)) as typeof WsClient
const { WebSocketServer } = wsMod

const cleanups: Array<() => Promise<void>> = []
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

function sendRawHttp(options: {
  port: number
  method?: string
  path: string
  headers?: Record<string, string>
  body?: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
      }
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

function openRawWs(url: string, headers: Record<string, string> = {}) {
  return new Promise<{ ws?: WsClient; status?: number }>((resolve) => {
    const ws = new WebSocket(url, { headers })
    let settled = false
    const done = (result: { ws?: WsClient; status?: number }) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    ws.once('open', () => done({ ws }))
    ws.once('unexpected-response', (_req, res) => {
      res.resume()
      done({ status: res.statusCode ?? 0 })
    })
    ws.once('error', () => done({ status: 0 }))
  })
}

describe('daemon attach config validation', () => {
  it('defaults to embedded and validates HTTP(S) targets and flag combinations', () => {
    expect(parseElectronStartupMode([], {})).toEqual({ mode: 'embedded' })
    expect(parseDaemonAttachTarget('http://127.0.0.1:8787')).toEqual({
      kind: 'http',
      origin: 'http://127.0.0.1:8787',
      targetKey: 'http://127.0.0.1:8787',
    })
    expect(parseDaemonAttachTarget('https://mini.tailnet.ts.net')).toEqual({
      kind: 'http',
      origin: 'https://mini.tailnet.ts.net',
      targetKey: 'https://mini.tailnet.ts.net',
    })
    expect(() => parseDaemonAttachTarget('http://192.168.1.50:8787')).toThrow(/loopback/i)
    expect(() => parseDaemonAttachTarget('https://user:pass@mini.tailnet.ts.net')).toThrow(
      /credentials/i
    )
    expect(() => parseDaemonAttachTarget('https://mini.tailnet.ts.net/subpath')).toThrow(
      /bare origin/i
    )
    expect(() => parseDaemonAttachTarget('https://mini.tailnet.ts.net?x=1')).toThrow(/bare origin/i)
    expect(() =>
      parseElectronStartupMode(
        ['--migrate-credentials-to-key-file', '/tmp/key', '--attach', 'http://127.0.0.1:8787'],
        {}
      )
    ).toThrow(/Cannot combine/i)
    expect(
      parseElectronStartupMode(['--attach', 'http://127.0.0.1:8787', '--', '--attach', 'bad'], {})
        .mode
    ).toBe('attach')
    expect(() => parseElectronStartupMode(['--attach', '   '], {})).toThrow(/Missing value/i)
    expect(() =>
      parseElectronStartupMode(
        ['--attach', 'http://127.0.0.1:8787', '--attach', 'https://mini.tailnet.ts.net'],
        {}
      )
    ).toThrow(/Duplicate flag/i)
    expect(parseElectronStartupMode([], { OPENPI_MIGRATE_KEY_FILE: '/tmp/master.key' }).mode).toBe(
      'migrate'
    )
  })

  it('rejects symlink and non-0600 Unix sockets on POSIX', () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('openpi-attach-cfg-')
    const regular = path.join(dir, 'not-a-sock')
    fs.writeFileSync(regular, 'x', { mode: 0o600 })
    expect(() => parseDaemonAttachTarget(`unix://${regular}`)).toThrow(/not a Unix domain socket/i)
    const link = path.join(dir, 'link.sock')
    fs.symlinkSync(regular, link)
    expect(() => parseDaemonAttachTarget(`unix://${link}`)).toThrow(/not a Unix domain socket/i)
  })
})

describe('daemonAttachProxy security and forwarding', () => {
  it('forwards HTTP, SSE, and WS PTY while enforcing Host/Origin/Sec-Fetch-Site and stripping x-forwarded-*', async () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('openpi-proxy-')
    const socketPath = path.join(dir, 'daemon.sock')
    const seenHeaders: Array<Record<string, string | string[] | undefined>> = []

    const upstream = http.createServer((req, res) => {
      seenHeaders.push(req.headers)
      if (req.url === '/api/sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write('data: hello-sse\n\n')
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ url: req.url, auth: req.headers.authorization ?? null }))
    })
    const wss = new WebSocketServer({ noServer: true })
    upstream.on('upgrade', (req, socket, head) => {
      seenHeaders.push(req.headers)
      wss.handleUpgrade(req, socket, head, (ws: WsClient) => {
        ws.on('message', (msg: Buffer) => ws.send(`echo:${msg.toString('utf8')}`))
      })
    })
    await new Promise<void>((resolve) => upstream.listen(socketPath, resolve))
    fs.chmodSync(socketPath, 0o600)
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          wss.close(() => upstream.close(() => resolve()))
          upstream.closeAllConnections()
        })
    )

    const target = parseDaemonAttachTarget(`unix://${socketPath}`)
    expect(target.kind).toBe('unix')
    const proxy = await startDaemonAttachProxy(socketPath)
    cleanups.push(() => proxy.stop())
    const proxyCookie = `${proxy.proxyCookieName}=${proxy.proxySecret}`
    const base = { Host: `127.0.0.1:${proxy.port}`, Cookie: proxyCookie }
    const reqStatus = async (req: Parameters<typeof sendRawHttp>[0]) =>
      (await sendRawHttp(req)).status

    const okGet = await sendRawHttp({
      port: proxy.port,
      path: '/api/health',
      headers: {
        ...base,
        Cookie: `${proxyCookie}; openpi_files=keep`,
        'X-Forwarded-For': '203.0.113.10',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'evil.example',
        Forwarded: 'for=203.0.113.10',
      },
    })
    expect(okGet.status).toBe(200)
    expect(JSON.parse(okGet.body)).toEqual({ url: '/api/health', auth: null })
    expect(seenHeaders[0].cookie).toBe('openpi_files=keep')
    expect(seenHeaders[0]['x-forwarded-for']).toBeUndefined()
    expect(seenHeaders[0]['x-forwarded-proto']).toBeUndefined()
    expect(seenHeaders[0]['x-forwarded-host']).toBeUndefined()
    expect(seenHeaders[0].forwarded).toBeUndefined()
    expect(seenHeaders[0].authorization).toBeUndefined()

    const sseRes = await sendRawHttp({ port: proxy.port, path: '/api/sse', headers: base })
    expect(sseRes.status).toBe(200)
    expect(sseRes.body).toContain('data: hello-sse')

    // Reject bad Host, foreign Origin, missing Origin+Sec-Fetch-Site on POST/PUT, bad Sec-Fetch-Site on /api/files/.
    expect(
      await reqStatus({
        port: proxy.port,
        path: '/api/health',
        headers: { Host: 'evil.test', Cookie: proxyCookie },
      })
    ).toBe(403)
    expect(
      await reqStatus({
        port: proxy.port,
        path: '/api/health',
        headers: { ...base, Origin: 'https://evil.test' },
      })
    ).toBe(403)
    expect(
      await reqStatus({ port: proxy.port, method: 'POST', path: '/api/rpc', headers: base })
    ).toBe(403)
    expect(
      await reqStatus({ port: proxy.port, method: 'PUT', path: '/api/uploads/t1', headers: base })
    ).toBe(403)
    expect(
      await reqStatus({
        port: proxy.port,
        method: 'POST',
        path: '/api/rpc',
        headers: { ...base, 'Sec-Fetch-Site': 'same-origin' },
      })
    ).toBe(200)
    expect(
      await reqStatus({
        port: proxy.port,
        path: '/api/files/secret.txt',
        headers: { ...base, 'Sec-Fetch-Site': 'cross-site' },
      })
    ).toBe(403)

    // WS upgrade requires proxy cookie + Origin or Sec-Fetch-Site: same-origin and rejects non-PTY paths.
    expect(
      (await openRawWs(`ws://127.0.0.1:${proxy.port}/api/other`, { Cookie: proxyCookie })).status
    ).toBe(404)
    expect(
      (
        await openRawWs(`ws://127.0.0.1:${proxy.port}/api/pty/ws?ticket=abc`, {
          Origin: proxy.origin,
        })
      ).status
    ).toBe(403)
    expect(
      (
        await openRawWs(`ws://127.0.0.1:${proxy.port}/api/pty/ws?ticket=abc`, {
          Cookie: proxyCookie,
        })
      ).status
    ).toBe(403)
    expect(
      (
        await openRawWs(`ws://127.0.0.1:${proxy.port}/api/pty/ws?ticket=abc`, {
          Cookie: proxyCookie,
          Origin: 'https://evil.test',
        })
      ).status
    ).toBe(403)

    const wsRes = await openRawWs(`ws://127.0.0.1:${proxy.port}/api/pty/ws?ticket=abc`, {
      Cookie: `${proxyCookie}; openpi_files=keep`,
      Origin: proxy.origin,
      'X-Forwarded-Proto': 'https',
    })
    expect(wsRes.ws).toBeDefined()
    const echoed = await new Promise<string>((resolve) => {
      wsRes.ws?.once('message', (data: Buffer) => resolve(data.toString('utf8')))
      wsRes.ws?.send('ping-pty')
    })
    expect(echoed).toBe('echo:ping-pty')
    expect(seenHeaders[seenHeaders.length - 1].cookie).toBe('openpi_files=keep')
    expect(seenHeaders[seenHeaders.length - 1]['x-forwarded-proto']).toBeUndefined()
    wsRes.ws?.close()
  })
})
