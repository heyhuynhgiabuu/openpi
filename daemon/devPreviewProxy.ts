import http, { type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { createCfAccessVerifier, enforceCfAccessHttp, type CfAccessConfig } from './cfAccess'
import {
  buildPreviewOrigin,
  checkPreviewHttpOrigin,
  parsePreviewHostSlug,
  sanitizeDownstreamHeaders,
  sanitizeUpstreamHeaders,
  validatePreviewRequestTarget,
} from './devPreviewHeaders'
import { isDevPreviewPortBlocked, type DevPreviewStore } from './devPreviewStore'
import { connectLoopbackSocket, handleDevPreviewUpgrade } from './devPreviewWs'

const UPSTREAM_REQUEST_TIMEOUT_MS = 30_000

export interface DevPreviewProxyOptions {
  readonly port: number
  readonly baseDomain: string
  readonly store: DevPreviewStore
  readonly getBlockedPorts: () => ReadonlySet<number>
  readonly cfAccess?: CfAccessConfig
}

export interface RunningDevPreviewProxy {
  readonly port: number
  readonly baseDomain: string
  stop(): Promise<void>
}

function sendPlain(response: ServerResponse, status: number, text: string): void {
  if (response.headersSent) {
    if (!response.writableEnded) response.end()
    return
  }
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(text)
}

export async function startDevPreviewProxy(
  options: DevPreviewProxyOptions
): Promise<RunningDevPreviewProxy> {
  const cfAccess = options.cfAccess ? createCfAccessVerifier(options.cfAccess) : undefined
  const activeTunnels = new Set<Duplex>()
  const activeSockets = new Set<Duplex>()
  let actualPort = options.port

  const server = http.createServer(async (request, response) => {
    try {
      const cfCheck = await enforceCfAccessHttp(cfAccess, request, response)
      if (!cfCheck) return

      const parsedHost = parsePreviewHostSlug(request.headers.host, options.baseDomain)
      if (!parsedHost) {
        sendPlain(response, 404, 'Dev preview not found')
        return
      }
      const targetPath = validatePreviewRequestTarget(request.url)
      if (!targetPath) {
        sendPlain(response, 400, 'Invalid request target')
        return
      }
      const previewOrigin = buildPreviewOrigin(parsedHost.slug, options.baseDomain, actualPort)
      const originCheck = checkPreviewHttpOrigin(request, previewOrigin)
      if (!originCheck.ok) {
        sendPlain(response, originCheck.status, originCheck.error)
        return
      }
      const entry = await options.store.get(parsedHost.slug)
      if (!entry || isDevPreviewPortBlocked(entry.port, options.getBlockedPorts())) {
        sendPlain(response, 404, 'Dev preview not found')
        return
      }

      // Dial 127.0.0.1 -> ::1 BEFORE touching `request` so chunked/large/GET bodies stream intact on IPv6.
      let dialed: Awaited<ReturnType<typeof connectLoopbackSocket>>
      try {
        dialed = await connectLoopbackSocket(entry.port)
      } catch {
        sendPlain(response, 502, 'Dev preview upstream unavailable')
        return
      }
      if (request.destroyed || response.destroyed) {
        dialed.socket.destroy()
        return
      }
      activeSockets.add(dialed.socket)
      dialed.socket.once('close', () => activeSockets.delete(dialed.socket))

      const headers = {
        ...sanitizeUpstreamHeaders(request.headers, dialed.hostHeader),
        connection: 'close',
      }
      await new Promise<void>((resolve) => {
        let settled = false
        let cleanupListeners: (() => void) | null = null
        const done = () => {
          if (settled) return
          settled = true
          cleanupListeners?.()
          if (!dialed.socket.destroyed) dialed.socket.destroy()
          resolve()
        }

        let upstreamReq: http.ClientRequest
        try {
          // Omit `agent: false` so Node uses `createConnection` directly without pooling or leaking `dialed.socket`.
          upstreamReq = http.request(
            {
              hostname: dialed.host,
              family: dialed.family,
              port: entry.port,
              method: request.method ?? 'GET',
              path: targetPath,
              headers,
              createConnection: () => dialed.socket,
              timeout: UPSTREAM_REQUEST_TIMEOUT_MS,
            },
            (upstreamRes) => {
              const sanitized = sanitizeDownstreamHeaders(
                upstreamRes.headers,
                entry.port,
                previewOrigin
              )
              response.writeHead(upstreamRes.statusCode ?? 502, sanitized)
              upstreamRes.pipe(response)
              upstreamRes.once('end', done)
              upstreamRes.once('close', () => {
                if (!upstreamRes.complete && !response.destroyed) response.destroy()
                done()
              })
              upstreamRes.once('error', () => {
                if (!response.writableEnded) response.destroy()
                done()
              })
            }
          )
        } catch {
          sendPlain(response, 502, 'Dev preview upstream unavailable')
          done()
          return
        }

        const abortUpstream = () => {
          if (!upstreamReq.destroyed) upstreamReq.destroy()
          done()
        }
        const onResponseClose = () => {
          if (!response.writableEnded) abortUpstream()
          else done()
        }
        cleanupListeners = () => {
          request.unpipe(upstreamReq)
          request.off('aborted', abortUpstream)
          request.off('error', abortUpstream)
          response.off('close', onResponseClose)
        }

        upstreamReq.once('timeout', () => {
          upstreamReq.destroy(new Error('Upstream dev server timed out'))
        })
        upstreamReq.once('error', () => {
          if (response.headersSent) {
            if (!response.destroyed) response.destroy()
          } else {
            sendPlain(response, 502, 'Dev preview upstream unavailable')
          }
          done()
        })
        request.once('aborted', abortUpstream)
        request.once('error', abortUpstream)
        response.once('close', onResponseClose)
        request.pipe(upstreamReq)
      })
    } catch {
      sendPlain(response, 500, 'Dev preview proxy error')
    }
  })

  server.on('upgrade', (request, socket, head) => {
    void handleDevPreviewUpgrade(
      {
        store: options.store,
        baseDomain: options.baseDomain,
        getPreviewPort: () => actualPort,
        getBlockedPorts: options.getBlockedPorts,
        cfAccess,
        activeTunnels,
        activeSockets,
      },
      request,
      socket,
      head
    ).catch(() => {
      if (!socket.destroyed) socket.destroy()
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onErr = (err: Error) => reject(err)
    server.once('error', onErr)
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', onErr)
      const addr = server.address()
      if (addr && typeof addr === 'object') actualPort = addr.port
      resolve()
    })
  })

  return {
    port: actualPort,
    baseDomain: options.baseDomain,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        for (const sock of [...activeSockets]) {
          if (!sock.destroyed) sock.destroy()
        }
        activeSockets.clear()
        activeTunnels.clear()
        server.close((err) => (err ? reject(err) : resolve()))
        server.closeAllConnections()
      }),
  }
}
