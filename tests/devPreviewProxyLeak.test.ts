import http from 'node:http'
import net from 'node:net'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { createDevPreviewLifecycle } from '../daemon/devPreviewListener'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { runMigrations } from '../server/session/sessionMigration'
import { sendRaw } from './daemonRpcHarness'

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('Timed out waiting for condition')
}

async function createPreviewHarness(upstreamPort: number) {
  const db = await openNodeSqliteDatabase(':memory:')
  await runMigrations(db)
  const sessionIndex = await SessionIndexStore.open(db)
  await db.run(
    'insert into dev_previews (slug, port, label, cwd, created_at) values (?, ?, ?, ?, ?)',
    'app',
    upstreamPort,
    'App',
    null,
    new Date().toISOString()
  )
  const lifecycle = createDevPreviewLifecycle({
    db,
    dataDir: '/tmp/coca-test-preview-leak',
    sessionIndex,
    getDb: () => db,
    preview: { port: 0, baseDomain: 'localhost' },
  })
  const previewPort = await lifecycle.startProxy({})
  if (!previewPort) throw new Error('Expected previewPort to bind')
  return {
    previewPort,
    stop: async () => {
      await lifecycle.stop()
      await db.close()
    },
  }
}

describe('DevPreviewProxy HTTP socket reuse & stream drop cleanup', () => {
  it('opens exactly one upstream TCP socket per HTTP request and closes every socket cleanly', async () => {
    let connectionCount = 0
    let closedCount = 0
    const sockets = new Set<net.Socket>()
    const upstream = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`ok:${req.url}`)
    })
    upstream.on('connection', (sock) => {
      connectionCount += 1
      sockets.add(sock)
      sock.once('close', () => {
        sockets.delete(sock)
        closedCount += 1
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address()
    const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0
    const proxy = await createPreviewHarness(upstreamPort)

    try {
      for (let i = 1; i <= 3; i += 1) {
        const res = await sendRaw(proxy.previewPort, 'GET', `/req-${i}`, {
          host: `p-app.localhost:${proxy.previewPort}`,
        })
        expect(res.status).toBe(200)
        expect(res.text).toBe(`ok:/req-${i}`)
      }
      await waitForCondition(() => closedCount === 3)
      expect(connectionCount).toBe(3)
      expect(closedCount).toBe(3)
    } finally {
      await proxy.stop()
      for (const s of [...sockets]) s.destroy()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it('closes upstream socket promptly when the client disconnects mid-response', async () => {
    let closedCount = 0
    const sockets = new Set<net.Socket>()
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: hello\n\n')
    })
    upstream.on('connection', (sock) => {
      sockets.add(sock)
      sock.once('close', () => {
        sockets.delete(sock)
        closedCount += 1
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address()
    const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0
    const proxy = await createPreviewHarness(upstreamPort)

    try {
      await new Promise<void>((resolve, reject) => {
        const client = net.connect({ host: '127.0.0.1', port: proxy.previewPort, family: 4 })
        client.once('connect', () => {
          client.write(
            `GET /stream HTTP/1.1\r\nHost: p-app.localhost:${proxy.previewPort}\r\nConnection: close\r\n\r\n`
          )
        })
        client.once('data', () => {
          client.destroy()
          resolve()
        })
        client.once('error', reject)
      })
      await waitForCondition(() => closedCount === 1)
      expect(closedCount).toBe(1)
    } finally {
      await proxy.stop()
      for (const s of [...sockets]) s.destroy()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it('terminates downstream without forging chunked EOF when upstream drops via FIN or RST', async () => {
    for (const mode of ['fin', 'rst'] as const) {
      const sockets = new Set<net.Socket>()
      const upstream = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' })
        res.write('partial-chunk')
        setTimeout(() => {
          if (mode === 'rst') res.socket?.resetAndDestroy()
          else res.socket?.destroy()
        }, 25)
      })
      upstream.on('connection', (sock) => {
        sockets.add(sock)
        sock.once('close', () => sockets.delete(sock))
      })
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()))
      const addr = upstream.address()
      const upstreamPort = addr && typeof addr === 'object' ? addr.port : 0
      const proxy = await createPreviewHarness(upstreamPort)

      try {
        const raw = await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Downstream hung on upstream ${mode} drop`)),
            2000
          )
          const client = net.connect({ host: '127.0.0.1', port: proxy.previewPort, family: 4 })
          let received = ''
          client.once('connect', () => {
            client.write(
              `GET /drop-${mode} HTTP/1.1\r\nHost: p-app.localhost:${proxy.previewPort}\r\nConnection: close\r\n\r\n`
            )
          })
          client.on('data', (chunk) => {
            received += chunk.toString('utf8')
          })
          client.once('close', () => {
            clearTimeout(timer)
            resolve(received)
          })
          client.once('error', () => {
            clearTimeout(timer)
            resolve(received)
          })
        })
        expect(raw).toContain('partial-chunk')
        expect(raw).not.toContain('\r\n0\r\n\r\n')
      } finally {
        await proxy.stop()
        for (const s of [...sockets]) s.destroy()
        await new Promise<void>((resolve) => upstream.close(() => resolve()))
      }
    }
  })
})
