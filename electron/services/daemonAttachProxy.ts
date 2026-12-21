import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import type { Duplex } from 'node:stream'

const FORWARDED_STRIP_HEADERS = new Set([
  'x-forwarded-proto',
  'x-forwarded-for',
  'x-forwarded-host',
  'forwarded',
])
const PTY_WS_PATH = '/api/pty/ws'

export interface RunningAttachProxy {
  readonly origin: string
  readonly port: number
  stop(): Promise<void>
}

function firstHeader(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseOriginFormUrl(rawUrl: string, expectedOrigin: string): URL {
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.includes('\\')) {
    throw new Error('origin-form URL required')
  }
  const parsed = new URL(rawUrl, expectedOrigin)
  if (parsed.origin !== expectedOrigin) {
    throw new Error('origin-form URL required')
  }
  return parsed
}

function checkProxySecurity(
  request: IncomingMessage,
  expectedHost: string,
  expectedOrigin: string,
  pathname: string,
  isUpgrade: boolean
): boolean {
  const host = firstHeader(request.headers.host)?.toLowerCase()
  if (host !== expectedHost) return false

  const origin = firstHeader(request.headers.origin)
  let originMatched = false
  if (origin !== null) {
    try {
      if (new URL(origin).origin !== expectedOrigin) return false
      originMatched = true
    } catch {
      return false
    }
  }

  const fetchSite = firstHeader(request.headers['sec-fetch-site'])?.toLowerCase() ?? null
  const method = (request.method ?? 'GET').toUpperCase()
  const isMutatingOrUpgrade = isUpgrade || (method !== 'GET' && method !== 'HEAD')
  if (isMutatingOrUpgrade) {
    if (fetchSite !== null && fetchSite !== 'same-origin') return false
    if (!originMatched && fetchSite !== 'same-origin') return false
  } else if (
    fetchSite !== null &&
    (pathname === '/api/files' || pathname.startsWith('/api/files/')) &&
    fetchSite !== 'same-origin' &&
    fetchSite !== 'none'
  ) {
    return false
  }
  return true
}

function sanitizeHeaders(
  rawHeaders: IncomingMessage['headers'],
  targetHost: string
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {}
  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = key.toLowerCase()
    if (value === undefined || FORWARDED_STRIP_HEADERS.has(lower)) continue
    out[lower] = value
  }
  out.host = targetHost
  return out
}

function sendForbidden(response: ServerResponse): void {
  if (response.headersSent) {
    response.end()
    return
  }
  response.writeHead(403, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'close',
  })
  response.end(JSON.stringify({ error: 'forbidden_origin' }))
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.destroy()
  }
}

function formatRawUpgradeRequest(
  request: IncomingMessage,
  expectedHost: string,
  requestTarget: string
): string {
  const lines = [`${request.method ?? 'GET'} ${requestTarget} HTTP/1.1`]
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    const name = request.rawHeaders[i]
    const value = request.rawHeaders[i + 1]
    if (!name || value === undefined) continue
    const lower = name.toLowerCase()
    if (FORWARDED_STRIP_HEADERS.has(lower) || lower === 'host') continue
    lines.push(`${name}: ${value}`)
  }
  lines.push(`Host: ${expectedHost}`)
  return `${lines.join('\r\n')}\r\n\r\n`
}

/**
 * Starts a loopback-only HTTP/SSE/WebSocket forwarder to a `0600` POSIX Unix socket daemon.
 * Because `daemon/httpOrigin.ts` bypasses Host/Origin checks on `isUnixSocket: true`, this
 * proxy enforces strict `Host`, `Origin`, and `Sec-Fetch-Site` invariants and strips
 * `x-forwarded-*` headers before forwarding. It NEVER injects `Authorization` headers.
 */
export function startDaemonAttachProxy(socketPath: string): Promise<RunningAttachProxy> {
  const tunnels = new Set<net.Socket>()
  let expectedHost = ''
  let expectedOrigin = ''

  const server = http.createServer((request, response) => {
    const rawUrl = request.url ?? '/'
    let parsedUrl: URL
    try {
      parsedUrl = parseOriginFormUrl(rawUrl, expectedOrigin)
    } catch {
      response.writeHead(400, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        connection: 'close',
      })
      response.end(JSON.stringify({ error: 'invalid_url' }))
      return
    }
    const requestTarget = `${parsedUrl.pathname}${parsedUrl.search}`
    if (!checkProxySecurity(request, expectedHost, expectedOrigin, parsedUrl.pathname, false)) {
      sendForbidden(response)
      return
    }
    const upstream = http.request(
      {
        socketPath,
        method: request.method ?? 'GET',
        path: requestTarget,
        headers: sanitizeHeaders(request.headers, expectedHost),
      },
      (upstreamRes) => {
        response.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.on('error', () => response.destroy())
        upstreamRes.on('aborted', () => response.destroy())
        upstreamRes.on('close', () => {
          if (!upstreamRes.complete && !response.writableEnded) response.destroy()
        })
        upstreamRes.pipe(response)
      }
    )
    upstream.on('error', () => {
      if (!response.headersSent) {
        response.writeHead(502, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          connection: 'close',
        })
        response.end(JSON.stringify({ error: 'daemon_unreachable' }))
      } else {
        response.destroy()
      }
    })
    request.on('aborted', () => upstream.destroy())
    response.on('close', () => {
      if (!response.writableEnded) upstream.destroy()
    })
    request.pipe(upstream)
  })

  server.on('upgrade', (request, clientSocket, head) => {
    clientSocket.on('error', () => undefined)
    const rawUrl = request.url ?? '/'
    let parsedUrl: URL
    try {
      parsedUrl = parseOriginFormUrl(rawUrl, expectedOrigin)
    } catch {
      rejectUpgrade(clientSocket, 400, 'Bad Request')
      return
    }
    if (parsedUrl.pathname !== PTY_WS_PATH) {
      rejectUpgrade(clientSocket, 404, 'Not Found')
      return
    }
    if (!checkProxySecurity(request, expectedHost, expectedOrigin, parsedUrl.pathname, true)) {
      rejectUpgrade(clientSocket, 403, 'Forbidden')
      return
    }
    const requestTarget = `${parsedUrl.pathname}${parsedUrl.search}`

    const upstream = net.createConnection(socketPath)
    let connected = false
    tunnels.add(upstream)
    const dropTunnel = (): void => {
      tunnels.delete(upstream)
      if (!upstream.destroyed) upstream.destroy()
      if (!clientSocket.destroyed) clientSocket.destroy()
    }
    upstream.on('error', () => {
      tunnels.delete(upstream)
      if (connected) {
        dropTunnel()
        return
      }
      rejectUpgrade(clientSocket, 502, 'Bad Gateway')
    })
    upstream.once('connect', () => {
      connected = true
      if (clientSocket.destroyed) {
        dropTunnel()
        return
      }
      upstream.write(formatRawUpgradeRequest(request, expectedHost, requestTarget))
      if (head.length > 0) upstream.write(head)
      clientSocket.pipe(upstream)
      upstream.pipe(clientSocket)
    })
    clientSocket.once('close', dropTunnel)
    upstream.once('close', dropTunnel)
  })

  return new Promise<RunningAttachProxy>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      expectedHost = `127.0.0.1:${port}`
      expectedOrigin = `http://${expectedHost}`
      resolve({
        origin: expectedOrigin,
        port,
        stop: () =>
          new Promise<void>((done) => {
            for (const socket of [...tunnels]) socket.destroy()
            tunnels.clear()
            server.close(() => done())
            server.closeAllConnections()
          }),
      })
    })
  })
}
