import http from 'node:http'
import net from 'node:net'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { pinnedHttpRequest, WebResponseTooLargeError } from '../electron/services/webHttp'

const servers: Array<http.Server | net.Server> = []

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ port: number; url: string }> {
  const server = http.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected TCP address')
  return { port: addr.port, url: `http://127.0.0.1:${addr.port}` }
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()))
  }
})

describe('pinnedHttpRequest', () => {
  it('pins DNS via default agent createConnection, decompresses gzip, and aborts zip bombs', async () => {
    const srv = await startServer((req, res) => {
      if (req.url === '/gzip') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' })
        res.end(zlib.gzipSync(Buffer.from('hello pinned gzip')))
        return
      }
      if (req.url === '/bomb') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' })
        res.end(zlib.gzipSync(Buffer.alloc(2 * 1024 * 1024, 'A')))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('plain ok')
    })

    const resolveToLoopback = async () => [{ address: '127.0.0.1', family: 4 as const }]
    const ok = await pinnedHttpRequest({
      method: 'GET',
      url: new URL(`http://fake.invalid:${srv.port}/gzip`),
      resolveHost: resolveToLoopback,
      env: {},
    })
    expect(ok.status).toBe(200)
    expect(ok.body.toString('utf8')).toBe('hello pinned gzip')

    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${srv.port}/bomb`),
        resolveHost: resolveToLoopback,
        maxDecodedBytes: 64 * 1024,
        env: {},
      })
    ).rejects.toBeInstanceOf(WebResponseTooLargeError)
  })

  it('honors AbortSignal and rejects non-http upstream proxy schemes', async () => {
    const srv = await startServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200)
        res.end('late')
      }, 500)
    })
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 30)
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${srv.port}/slow`),
        resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
        signal: ac.signal,
        env: {},
      })
    ).rejects.toThrow()

    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL('https://example.com/'),
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        env: { HTTPS_PROXY: 'socks5://127.0.0.1:1080' },
      })
    ).rejects.toThrow(/unsupported/i)
  })

  it('decompresses deflate, enforces maxWireBytes, and times out/aborts hanging DNS', async () => {
    const srv = await startServer((req, res) => {
      if (req.url === '/deflate') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'deflate' })
        res.end(zlib.deflateSync(Buffer.from('hello deflate')))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('A'.repeat(4096))
    })
    const resolveToLoopback = async () => [{ address: '127.0.0.1', family: 4 as const }]

    const deflated = await pinnedHttpRequest({
      method: 'GET',
      url: new URL(`http://fake.invalid:${srv.port}/deflate`),
      resolveHost: resolveToLoopback,
      env: {},
    })
    expect(deflated.body.toString('utf8')).toBe('hello deflate')

    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${srv.port}/big`),
        resolveHost: resolveToLoopback,
        maxWireBytes: 256,
        env: {},
      })
    ).rejects.toBeInstanceOf(WebResponseTooLargeError)

    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${srv.port}/dns-timeout`),
        resolveHost: () => new Promise(() => undefined),
        timeoutMs: 40,
        env: {},
      })
    ).rejects.toThrow(/timed out/i)

    const ac = new AbortController()
    setTimeout(() => ac.abort(), 25)
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${srv.port}/dns-abort`),
        resolveHost: () => new Promise(() => undefined),
        timeoutMs: 5000,
        signal: ac.signal,
        env: {},
      })
    ).rejects.toMatchObject({ name: 'AbortError' })

    const slowSrv = await startServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.end('too late')
      }, 200)
    })
    const budgetStart = Date.now()
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${slowSrv.port}/budget`),
        resolveHost: async () => {
          await new Promise((resolve) => setTimeout(resolve, 120))
          return [{ address: '127.0.0.1', family: 4 as const }]
        },
        timeoutMs: 160,
        env: {},
      })
    ).rejects.toThrow(/timed out/i)
    expect(Date.now() - budgetStart).toBeLessThan(260)
  })

  it('aborts streaming gzip promptly and fails fast on premature socket close', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' })
      const gzip = zlib.createGzip()
      gzip.pipe(res)
      gzip.write('partial chunk')
      gzip.flush()
    })
    const ac = new AbortController()
    const startedAbort = Date.now()
    setTimeout(() => ac.abort(), 30)
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${srv.port}/stream-gzip`),
        resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 5000,
        signal: ac.signal,
        env: {},
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - startedAbort).toBeLessThan(1000)

    const rawServer = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Length: 100\r\nContent-Type: text/plain\r\n\r\nhello'
        )
        socket.destroy()
      })
    })
    servers.push(rawServer)
    await new Promise<void>((resolve) => rawServer.listen(0, '127.0.0.1', resolve))
    const rawAddr = rawServer.address()
    if (!rawAddr || typeof rawAddr === 'string') throw new Error('Expected TCP address')

    const startedClose = Date.now()
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL(`http://fake.invalid:${rawAddr.port}/truncated`),
        resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 5000,
        env: {},
      })
    ).rejects.toThrow(/closed|aborted/i)
    expect(Date.now() - startedClose).toBeLessThan(1000)
  })
})
