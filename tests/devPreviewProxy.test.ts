import http from 'node:http'
import net from 'node:net'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { createDevPreviewLifecycle } from '../daemon/devPreviewListener'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { createRemoteHandlers } from '../server/remote/handlers'
import { startRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { runMigrations } from '../server/session/sessionMigration'
import { sendRaw } from './daemonRpcHarness'

async function startUpstreamServer(host: '127.0.0.1' | '::1') {
  const seenHeaders: Array<http.IncomingHttpHeaders> = []
  const sockets = new Set<net.Socket>()
  const server = http.createServer((req, res) => {
    seenHeaders.push(req.headers)
    res.writeHead(200, {
      'content-type': 'text/plain',
      'set-cookie': 'app_sid=123; Path=/; Domain=.hbuu.tech; HttpOnly',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'alt-svc': 'h3=":443"',
      location: `http://127.0.0.1:${port}/dashboard`,
    })
    res.end(`ok:${req.url}:${req.headers.host}`)
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.once('close', () => sockets.delete(s))
  })
  server.on('upgrade', (req, socket) => {
    seenHeaders.push(req.headers)
    if (req.url === '/reject-ws') {
      socket.end('HTTP/1.1 403 Forbidden\r\nSet-Cookie: bad=1; Domain=.hbuu.tech\r\n\r\n')
      return
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: ws=1; Domain=.hbuu.tech\r\n\r\n'
    )
    socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])))
  })
  await new Promise<void>((resolve) => server.listen(0, host, () => resolve()))
  const addr = server.address()
  const port = addr && typeof addr === 'object' ? addr.port : 0
  return {
    port,
    seenHeaders,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of [...sockets]) s.destroy()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

function sendRawUpgrade(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port, family: 4 })
    let out = ''
    const timer = setTimeout(() => {
      sock.destroy()
      reject(new Error(`sendRawUpgrade timed out; received: ${JSON.stringify(out)}`))
    }, 2000)
    const finish = (val: string) => {
      clearTimeout(timer)
      resolve(val)
    }
    sock.once('connect', () => sock.write(rawRequest))
    sock.on('data', (chunk) => {
      out += chunk.toString('utf8')
      if (out.includes('echo:ping') || out.includes('403') || out.includes('404')) {
        sock.destroy()
        finish(out)
      }
    })
    sock.once('end', () => finish(out))
    sock.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

describe('DevPreviewProxy HTTP, WS upgrade, IPv6 fallback, and RPC role boundaries', () => {
  it('forwards HTTP & WS upgrades with stripped cookies/HSTS/Domain=, blocks daemon ports, and enforces viewer role', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices)
    const sessionIndex = await SessionIndexStore.open(db)
    const hub = new SseHub(new GateRegistry())
    const upstream = await startUpstreamServer('127.0.0.1')

    const lifecycle = createDevPreviewLifecycle({
      db,
      dataDir: '/tmp/coca-test-preview',
      sessionIndex,
      getDb: () => db,
      preview: { port: 0, baseDomain: 'localhost' },
    })
    const rpc = createRpcDispatcher({
      methods: new Map(lifecycle.methods),
      isControlEnabled: () => true,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })
    const daemonServer = await startRemoteServer({
      auth,
      handlers: createRemoteHandlers({ isControlEnabled: () => true }),
      hub,
      port: 0,
      host: '127.0.0.1',
      rpc,
    })
    const previewPort = await lifecycle.startProxy({ primaryPort: daemonServer.port })
    if (!previewPort) throw new Error('Expected previewPort to bind')

    const origin = `http://127.0.0.1:${daemonServer.port}`
    const hdr = (tok: string) => ({
      origin,
      'content-type': 'application/json',
      authorization: `Bearer ${tok}`,
    })

    try {
      const owner = await auth.pair(auth.beginPairing().code, 'Owner', '127.0.0.1')
      const viewer = await auth.pair(auth.beginPairing().code, 'Viewer', '127.0.0.1')
      if (!owner.ok || !viewer.ok) throw new Error('pair failed')
      await auth.setDeviceRole(viewer.device.id, 'viewer')

      // Blocked daemon port is rejected at register time.
      const blockedReg = await sendRaw(
        daemonServer.port,
        'POST',
        '/api/rpc/devPreview.register',
        hdr(owner.deviceToken),
        JSON.stringify({ slug: 'daemon', port: daemonServer.port })
      )
      expect(blockedReg.status).toBe(400)

      // Viewer cannot register (403) but can list (200).
      const viewerReg = await sendRaw(
        daemonServer.port,
        'POST',
        '/api/rpc/devPreview.register',
        hdr(viewer.deviceToken),
        JSON.stringify({ slug: 'web', port: upstream.port })
      )
      expect(viewerReg.status).toBe(403)

      // Owner registers upstream dev server.
      const regRes = await sendRaw(
        daemonServer.port,
        'POST',
        '/api/rpc/devPreview.register',
        hdr(owner.deviceToken),
        JSON.stringify({ slug: 'web', port: upstream.port, label: 'Vite App' })
      )
      expect(regRes.status).toBe(200)
      const registered = (JSON.parse(regRes.text) as { data: { url: string } }).data
      expect(registered.url).toBe(`http://p-web.localhost:${previewPort}`)

      // HTTP forwarding strips Cookie/Authorization/Cf-Access-* upstream and Domain=/HSTS/Alt-Svc downstream.
      const httpRes = await sendRaw(previewPort, 'GET', '/hello?x=1', {
        host: `p-web.localhost:${previewPort}`,
        cookie: 'CF_Authorization=secret; coca_file_session=tok',
        authorization: 'Bearer secret',
        'cf-access-jwt-assertion': 'jwt',
      })
      expect(httpRes.status).toBe(200)
      expect(httpRes.text).toBe(`ok:/hello?x=1:127.0.0.1:${upstream.port}`)
      expect(httpRes.headers['strict-transport-security']).toBeUndefined()
      expect(httpRes.headers['alt-svc']).toBeUndefined()
      expect(httpRes.headers['set-cookie']).toEqual(['app_sid=123; Path=/; HttpOnly'])
      expect(httpRes.headers.location).toBe(`http://p-web.localhost:${previewPort}/dashboard`)
      expect(upstream.seenHeaders[0]?.cookie).toBeUndefined()
      expect(upstream.seenHeaders[0]?.authorization).toBeUndefined()
      expect(upstream.seenHeaders[0]?.['cf-access-jwt-assertion']).toBeUndefined()

      // Unregistered host fails closed with 404.
      const unknownRes = await sendRaw(previewPort, 'GET', '/', {
        host: `p-missing.localhost:${previewPort}`,
      })
      expect(unknownRes.status).toBe(404)

      // WS upgrade succeeds with exact Origin, strips Set-Cookie Domain=, and tunnels frames.
      const wsKey = Buffer.alloc(16, 7).toString('base64')
      const wsOut = await sendRawUpgrade(
        previewPort,
        [
          'GET /hmr HTTP/1.1',
          `Host: p-web.localhost:${previewPort}`,
          `Origin: http://p-web.localhost:${previewPort}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Cookie: CF_Authorization=secret',
          '',
          'ping',
        ].join('\r\n')
      )
      expect(wsOut).toContain('HTTP/1.1 101 Switching Protocols')
      expect(wsOut).toContain('set-cookie: ws=1')
      expect(wsOut.toLowerCase()).not.toContain('domain=.hbuu.tech')
      expect(wsOut).toContain('echo:ping')

      // Cross-origin WS upgrade is rejected (CSWSH protection).
      const crossOriginWs = await sendRawUpgrade(
        previewPort,
        [
          'GET /hmr HTTP/1.1',
          `Host: p-web.localhost:${previewPort}`,
          'Origin: https://coca.hbuu.tech',
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          `Sec-WebSocket-Key: ${wsKey}`,
          '',
          '',
        ].join('\r\n')
      )
      expect(crossOriginWs).toContain('403')

      // Non-101 upstream WS response strips Set-Cookie Domain= and closes without piping.
      const rejectedWs = await sendRawUpgrade(
        previewPort,
        [
          'GET /reject-ws HTTP/1.1',
          `Host: p-web.localhost:${previewPort}`,
          `Origin: http://p-web.localhost:${previewPort}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          `Sec-WebSocket-Key: ${wsKey}`,
          '',
          '',
        ].join('\r\n')
      )
      expect(rejectedWs).toContain('403 Forbidden')
      expect(rejectedWs).toContain('set-cookie: bad=1')
      expect(rejectedWs.toLowerCase()).not.toContain('domain=.hbuu.tech')
    } finally {
      await lifecycle.stop()
      await daemonServer.stop()
      await upstream.stop()
      hub.stop()
      await db.close()
    }
  })

  it('falls back from 127.0.0.1 to IPv6 ::1 when upstream dev server binds ::1 only', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const sessionIndex = await SessionIndexStore.open(db)
    let ipv6Upstream: Awaited<ReturnType<typeof startUpstreamServer>> | null = null
    try {
      ipv6Upstream = await startUpstreamServer('::1')
    } catch {
      await db.close()
      return
    }
    const lifecycle = createDevPreviewLifecycle({
      db,
      dataDir: '/tmp/coca-test-preview-v6',
      sessionIndex,
      getDb: () => db,
      preview: { port: 0, baseDomain: 'localhost' },
    })
    const previewPort = await lifecycle.startProxy({})
    if (!previewPort) throw new Error('Expected previewPort')

    try {
      await db.run(
        'insert into dev_previews (slug, port, label, cwd, created_at) values (?, ?, ?, ?, ?)',
        'vite6',
        ipv6Upstream.port,
        'Vite6',
        null,
        new Date().toISOString()
      )
      const res = await sendRaw(previewPort, 'GET', '/v6', {
        host: `p-vite6.localhost:${previewPort}`,
      })
      expect(res.status).toBe(200)
      expect(res.text).toBe(`ok:/v6:[::1]:${ipv6Upstream.port}`)
    } finally {
      await lifecycle.stop()
      await ipv6Upstream.stop()
      await db.close()
    }
  })
})
