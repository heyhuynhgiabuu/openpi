import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDevPreviewProxy } from '../daemon/devPreviewProxy'
import { DevPreviewStore } from '../daemon/devPreviewStore'
import { MAX_CONCURRENT_WS_TUNNELS } from '../daemon/devPreviewWs'
import { runMigrations } from '../server/session/sessionMigration'
import { sendRaw } from './daemonRpcHarness'

const origFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = origFetch
  vi.restoreAllMocks()
})

function signJwt(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid: string,
  payload: Record<string, unknown>
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${body}`, 'ascii'), privateKey)
  return `${header}.${body}.${sig.toString('base64url')}`
}

describe('DevPreviewProxy dedicated Cloudflare Access AUD enforcement', () => {
  it('rejects missing or main-Coca AUD JWTs and accepts dedicated previewCfAccessAud JWTs', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 })
    ) as unknown as typeof fetch

    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('preview-ok')
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address()
    const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0

    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const store = new DevPreviewStore(db)
    await store.upsert({ slug: 'app', port: upstreamPort, label: 'App' })

    const proxy = await startDevPreviewProxy({
      port: 0,
      baseDomain: 'hbuu.tech',
      store,
      getBlockedPorts: () => new Set(),
      cfAccess: { team: 'myteam.cloudflareaccess.com', aud: 'aud-preview-only' },
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const wrongAudJwt = signJwt(privateKey, 'k1', {
      iss: 'https://myteam.cloudflareaccess.com',
      aud: ['aud-coca-main'],
      exp: nowSec + 300,
    })
    const previewAudJwt = signJwt(privateKey, 'k1', {
      iss: 'https://myteam.cloudflareaccess.com',
      aud: ['aud-preview-only'],
      exp: nowSec + 300,
    })

    try {
      const noJwt = await sendRaw(proxy.port, 'GET', '/', { host: 'p-app.hbuu.tech' })
      expect(noJwt.status).toBe(403)

      const wrongAud = await sendRaw(proxy.port, 'GET', '/', {
        host: 'p-app.hbuu.tech',
        'cf-access-jwt-assertion': wrongAudJwt,
      })
      expect(wrongAud.status).toBe(403)

      const okRes = await sendRaw(proxy.port, 'GET', '/', {
        host: 'p-app.hbuu.tech',
        'cf-access-jwt-assertion': previewAudJwt,
      })
      expect(okRes.status).toBe(200)
      expect(okRes.text).toBe('preview-ok')
    } finally {
      await proxy.stop()
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve())
        upstream.closeAllConnections()
      })
      await db.close()
    }
  })

  it('streams chunked POST bodies larger than 64 KiB intact without truncation', async () => {
    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const body = Buffer.concat(chunks)
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(`len:${body.byteLength}:${body.subarray(0, 8).toString('utf8')}`)
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address()
    const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0

    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const store = new DevPreviewStore(db)
    await store.upsert({ slug: 'upload', port: upstreamPort, label: 'Upload' })

    const proxy = await startDevPreviewProxy({
      port: 0,
      baseDomain: 'localhost',
      store,
      getBlockedPorts: () => new Set(),
    })

    const payload = `START123${'x'.repeat(80 * 1024)}`
    try {
      const text = await new Promise<string>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: proxy.port,
            method: 'POST',
            path: '/chunked',
            headers: {
              host: `p-upload.localhost:${proxy.port}`,
              'transfer-encoding': 'chunked',
            },
          },
          (res) => {
            let out = ''
            res.on('data', (c: Buffer) => {
              out += c.toString('utf8')
            })
            res.on('end', () => resolve(out))
          }
        )
        req.on('error', reject)
        req.write(payload.slice(0, 40 * 1024))
        req.end(payload.slice(40 * 1024))
      })
      expect(text).toBe(`len:${Buffer.byteLength(payload)}:START123`)

      // Cross-site POST is blocked with 403 before reaching upstream.
      const csrfRes = await sendRaw(
        proxy.port,
        'POST',
        '/chunked',
        {
          host: `p-upload.localhost:${proxy.port}`,
          origin: 'https://evil.example',
          'sec-fetch-site': 'cross-site',
        },
        'bad'
      )
      expect(csrfRes.status).toBe(403)
    } finally {
      await proxy.stop()
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve())
        upstream.closeAllConnections()
      })
      await db.close()
    }
  })

  it('handles constructor header on WS upgrade without crashing and caps concurrent burst upgrades at 64', async () => {
    const upstreamSockets = new Set<net.Socket>()
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })
    upstream.on('connection', (s) => {
      upstreamSockets.add(s)
      s.once('close', () => upstreamSockets.delete(s))
    })
    upstream.on('upgrade', (_req, socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nConstructor: evil\r\n\r\n'
      )
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address()
    const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0

    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const store = new DevPreviewStore(db)
    await store.upsert({ slug: 'burst', port: upstreamPort, label: 'Burst' })

    const proxy = await startDevPreviewProxy({
      port: 0,
      baseDomain: 'localhost',
      store,
      getBlockedPorts: () => new Set(),
    })

    const wsKey = Buffer.alloc(16, 3).toString('base64')
    const rawUpgrade = [
      'GET /ws HTTP/1.1',
      `Host: p-burst.localhost:${proxy.port}`,
      `Origin: http://p-burst.localhost:${proxy.port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${wsKey}`,
      '',
      '',
    ].join('\r\n')

    const clientSockets: net.Socket[] = []
    try {
      const results = await Promise.all(
        Array.from(
          { length: MAX_CONCURRENT_WS_TUNNELS + 5 },
          () =>
            new Promise<string>((resolve, reject) => {
              const sock = net.connect({ host: '127.0.0.1', port: proxy.port, family: 4 })
              clientSockets.push(sock)
              sock.once('connect', () => sock.write(rawUpgrade))
              sock.once('data', (chunk) => resolve(chunk.toString('utf8')))
              sock.once('error', reject)
            })
        )
      )
      const switched = results.filter((r) => r.includes('101 Switching Protocols'))
      const rejected = results.filter((r) => r.includes('503 Too Many Connections'))
      expect(switched.length).toBe(MAX_CONCURRENT_WS_TUNNELS)
      expect(rejected.length).toBe(5)
    } finally {
      for (const s of clientSockets) s.destroy()
      for (const s of [...upstreamSockets]) s.destroy()
      await proxy.stop()
      await new Promise<void>((resolve) => {
        upstream.close(() => resolve())
        upstream.closeAllConnections()
      })
      await db.close()
    }
  })
})
