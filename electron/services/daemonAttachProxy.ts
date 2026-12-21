import { randomBytes } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import {
  checkAndStripCookie,
  checkProxySecurity,
  formatRawUpgradeRequest,
  parseOriginFormUrl,
  PROXY_COOKIE_NAME,
  rejectUpgrade,
  sanitizeHeaders,
  sendForbidden,
} from './daemonAttachProxyHttp'

const PTY_WS_PATH = '/api/pty/ws'

export interface RunningAttachProxy {
  readonly origin: string
  readonly port: number
  readonly proxyCookieName: string
  readonly proxySecret: string
  stop(): Promise<void>
}

/**
 * Starts a loopback-only HTTP/SSE/WebSocket forwarder to a `0600` POSIX Unix socket daemon.
 * Requires a per-proxy 256-bit `HttpOnly` capability cookie (preventing other local accounts
 * from reaching `/api/pair` or static assets over loopback) plus strict `Host`, `Origin`, and
 * `Sec-Fetch-Site` checks. Strips both the proxy cookie and `x-forwarded-*` headers before
 * forwarding and never injects `Authorization`.
 */
export function startDaemonAttachProxy(socketPath: string): Promise<RunningAttachProxy> {
  const tunnels = new Set<net.Socket>()
  const proxySecret = randomBytes(32).toString('base64url')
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
    const cookieCheck = checkAndStripCookie(request.headers.cookie, proxySecret)
    if (
      !cookieCheck.ok ||
      !checkProxySecurity(request, expectedHost, expectedOrigin, parsedUrl.pathname, false)
    ) {
      sendForbidden(response)
      return
    }
    const requestTarget = `${parsedUrl.pathname}${parsedUrl.search}`
    const upstream = http.request(
      {
        socketPath,
        method: request.method ?? 'GET',
        path: requestTarget,
        headers: sanitizeHeaders(request.headers, expectedHost, cookieCheck.stripped),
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
    const cookieCheck = checkAndStripCookie(request.headers.cookie, proxySecret)
    if (!cookieCheck.ok) {
      rejectUpgrade(clientSocket, 403, 'Forbidden')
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
      upstream.write(
        formatRawUpgradeRequest(request, expectedHost, requestTarget, cookieCheck.stripped)
      )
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
        proxyCookieName: PROXY_COOKIE_NAME,
        proxySecret,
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
