import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { createCfAccessVerifier, enforceCfAccessHttp, type CfAccessConfig } from './cfAccess'
import {
  buildPreviewOrigin,
  parsePreviewHostSlug,
  sanitizeDownstreamHeaders,
  sanitizeUpstreamHeaders,
  validatePreviewRequestTarget,
} from './devPreviewHeaders'
import { isDevPreviewPortBlocked, type DevPreviewStore } from './devPreviewStore'
import { handleDevPreviewUpgrade } from './devPreviewWs'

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

function forwardHttpAttempt(
  request: IncomingMessage,
  response: ServerResponse,
  params: {
    readonly host: '127.0.0.1' | '::1'
    readonly family: 4 | 6
    readonly port: number
    readonly targetPath: string
    readonly previewOrigin: string
    readonly bodyBuffer: Buffer | null
  }
): Promise<'ok' | 'econnrefused' | 'error'> {
  return new Promise((resolve) => {
    const targetHostHeader =
      params.family === 6 ? `[::1]:${params.port}` : `127.0.0.1:${params.port}`
    const headers = sanitizeUpstreamHeaders(request.headers, targetHostHeader)
    let settled = false
    const done = (result: 'ok' | 'econnrefused' | 'error') => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const upstreamReq = http.request(
      {
        hostname: params.host,
        family: params.family,
        port: params.port,
        method: request.method ?? 'GET',
        path: params.targetPath,
        headers,
        timeout: UPSTREAM_REQUEST_TIMEOUT_MS,
      },
      (upstreamRes) => {
        const sanitized = sanitizeDownstreamHeaders(
          upstreamRes.headers,
          params.port,
          params.previewOrigin
        )
        response.writeHead(upstreamRes.statusCode ?? 502, sanitized)
        upstreamRes.pipe(response)
        upstreamRes.once('end', () => done('ok'))
        upstreamRes.once('error', () => {
          if (!response.writableEnded) response.destroy()
          done('error')
        })
      }
    )

    upstreamReq.once('timeout', () => {
      upstreamReq.destroy(new Error('Upstream dev server timed out'))
    })
    upstreamReq.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED' && !response.headersSent) {
        done('econnrefused')
        return
      }
      sendPlain(response, 502, 'Dev preview upstream unavailable')
      done('error')
    })

    response.once('close', () => {
      if (!upstreamReq.destroyed) upstreamReq.destroy()
    })

    if (params.bodyBuffer !== null) {
      upstreamReq.end(params.bodyBuffer)
    } else {
      request.pipe(upstreamReq)
    }
  })
}

function readSmallRequestBody(request: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  const method = (request.method ?? 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return Promise.resolve(Buffer.alloc(0))
  const rawCl = request.headers['content-length']
  if (
    request.headers['transfer-encoding'] !== undefined ||
    typeof rawCl !== 'string' ||
    !/^\d+$/.test(rawCl.trim())
  ) {
    return Promise.resolve(null)
  }
  const cl = Number(rawCl.trim())
  if (!Number.isSafeInteger(cl) || cl > maxBytes) return Promise.resolve(null)
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let total = 0
    const onData = (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > maxBytes) {
        request.off('data', onData)
        resolve(null)
        return
      }
      chunks.push(chunk)
    }
    request.on('data', onData)
    request.once('end', () => resolve(Buffer.concat(chunks)))
    request.once('error', () => resolve(null))
  })
}

export async function startDevPreviewProxy(
  options: DevPreviewProxyOptions
): Promise<RunningDevPreviewProxy> {
  const cfAccess = options.cfAccess ? createCfAccessVerifier(options.cfAccess) : undefined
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
      const entry = await options.store.get(parsedHost.slug)
      if (!entry || isDevPreviewPortBlocked(entry.port, options.getBlockedPorts())) {
        sendPlain(response, 404, 'Dev preview not found')
        return
      }

      const previewOrigin = buildPreviewOrigin(parsedHost.slug, options.baseDomain, actualPort)
      // Buffer small bodies (<= 64 KiB) so ECONNREFUSED on 127.0.0.1 can safely retry ::1.
      const bodyBuffer = await readSmallRequestBody(request, 64 * 1024)
      const first = await forwardHttpAttempt(request, response, {
        host: '127.0.0.1',
        family: 4,
        port: entry.port,
        targetPath,
        previewOrigin,
        bodyBuffer,
      })
      if (first === 'econnrefused') {
        const second = await forwardHttpAttempt(request, response, {
          host: '::1',
          family: 6,
          port: entry.port,
          targetPath,
          previewOrigin,
          bodyBuffer,
        })
        if (second === 'econnrefused') {
          sendPlain(response, 502, 'Dev preview upstream unavailable')
        }
      }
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
        server.close((err) => (err ? reject(err) : resolve()))
        server.closeAllConnections()
      }),
  }
}
