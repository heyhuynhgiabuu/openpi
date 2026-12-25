import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import net, { type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { enforceCfAccessUpgrade, type CfAccessVerifier } from './cfAccess'
import {
  buildPreviewOrigin,
  parsePreviewHostSlug,
  sanitizeDownstreamHeaders,
  sanitizeUpstreamHeaders,
  validateWsUpgradeRequest,
} from './devPreviewHeaders'
import { isDevPreviewPortBlocked, type DevPreviewStore } from './devPreviewStore'

const MAX_WS_HEADER_BYTES = 16_384
const WS_HANDSHAKE_TIMEOUT_MS = 10_000
export const MAX_CONCURRENT_WS_TUNNELS = 64

export interface LoopbackDialResult {
  readonly socket: Socket
  readonly host: '127.0.0.1' | '::1'
  readonly family: 4 | 6
  readonly hostHeader: string
}

export interface DevPreviewWsDeps {
  readonly store: DevPreviewStore
  readonly baseDomain: string
  readonly getPreviewPort: () => number
  readonly getBlockedPorts: () => ReadonlySet<number>
  readonly cfAccess?: CfAccessVerifier
  readonly activeTunnels: Set<Duplex>
  readonly activeSockets: Set<Duplex>
}

function writeRawHttpError(socket: Duplex, status: number, message: string): void {
  if (!socket.destroyed) {
    socket.end(
      `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`
    )
  }
}

export function connectLoopbackSocket(port: number): Promise<LoopbackDialResult> {
  const dial = (host: '127.0.0.1' | '::1', family: 4 | 6) =>
    new Promise<Socket>((resolve, reject) => {
      const sock = net.connect({ host, port, family })
      const onConnect = () => {
        sock.off('error', onError)
        resolve(sock)
      }
      const onError = (err: Error) => {
        sock.off('connect', onConnect)
        sock.destroy()
        reject(err)
      }
      sock.once('connect', onConnect)
      sock.once('error', onError)
    })

  return dial('127.0.0.1', 4)
    .then((socket) => ({
      socket,
      host: '127.0.0.1' as const,
      family: 4 as const,
      hostHeader: `127.0.0.1:${port}`,
    }))
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNREFUSED') throw err
      return dial('::1', 6).then((socket) => ({
        socket,
        host: '::1' as const,
        family: 6 as const,
        hostHeader: `[::1]:${port}`,
      }))
    })
}

function serializeHeaders(
  firstLine: string,
  headers: Record<string, string | string[] | number | undefined>
): string {
  const lines = [firstLine]
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) lines.push(`${name}: ${item}`)
    } else {
      lines.push(`${name}: ${String(value)}`)
    }
  }
  return `${lines.join('\r\n')}\r\n\r\n`
}

function parseRawHttpResponseHead(headText: string): {
  readonly statusCode: number
  readonly statusLine: string
  readonly headers: IncomingHttpHeaders
} | null {
  const lines = headText.split('\r\n')
  const statusLine = lines[0] ?? ''
  const match = /^HTTP\/1\.[01]\s+(\d{3})(?:\s.*)?$/.exec(statusLine)
  if (!match) return null
  const statusCode = Number(match[1])
  // Prototype-free dictionary prevents `constructor`/`__proto__` header pollution crashes.
  const headers = Object.create(null) as IncomingHttpHeaders
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const val = line.slice(colon + 1).trim()
    const prev = headers[key]
    if (prev === undefined) headers[key] = val
    else if (Array.isArray(prev)) prev.push(val)
    else headers[key] = [prev, val]
  }
  return { statusCode, statusLine, headers }
}

export async function handleDevPreviewUpgrade(
  deps: DevPreviewWsDeps,
  request: IncomingMessage,
  clientSocket: Duplex,
  head: Buffer
): Promise<void> {
  // Reserve a tunnel slot synchronously before any await so concurrent bursts cannot bypass the cap.
  if (deps.activeTunnels.size >= MAX_CONCURRENT_WS_TUNNELS) {
    writeRawHttpError(clientSocket, 503, 'Too Many Connections')
    return
  }
  deps.activeTunnels.add(clientSocket)
  let handedOff = false

  try {
    const cfOk = await enforceCfAccessUpgrade(deps.cfAccess, request, clientSocket)
    if (!cfOk) return

    const parsedHost = parsePreviewHostSlug(request.headers.host, deps.baseDomain)
    if (!parsedHost) {
      writeRawHttpError(clientSocket, 404, 'Not Found')
      return
    }
    const previewOrigin = buildPreviewOrigin(
      parsedHost.slug,
      deps.baseDomain,
      deps.getPreviewPort()
    )
    const validation = validateWsUpgradeRequest(request, previewOrigin)
    if (!validation.ok) {
      writeRawHttpError(clientSocket, validation.status, validation.error)
      return
    }
    const entry = await deps.store.get(parsedHost.slug)
    if (!entry || isDevPreviewPortBlocked(entry.port, deps.getBlockedPorts())) {
      writeRawHttpError(clientSocket, 404, 'Not Found')
      return
    }
    if (clientSocket.destroyed) return

    let upstream: Socket
    let targetHostHeader: string
    try {
      const dialed = await connectLoopbackSocket(entry.port)
      upstream = dialed.socket
      targetHostHeader = dialed.hostHeader
    } catch {
      writeRawHttpError(clientSocket, 502, 'Bad Gateway')
      return
    }
    if (clientSocket.destroyed) {
      upstream.destroy()
      return
    }

    handedOff = true
    deps.activeSockets.add(clientSocket)
    deps.activeSockets.add(upstream)
    let handshakeDone = false
    let buffer = Buffer.alloc(0)
    const cleanup = () => {
      clearTimeout(timer)
      deps.activeTunnels.delete(clientSocket)
      deps.activeSockets.delete(clientSocket)
      deps.activeSockets.delete(upstream)
      if (!clientSocket.destroyed) clientSocket.destroy()
      if (!upstream.destroyed) upstream.destroy()
    }
    const timer = setTimeout(cleanup, WS_HANDSHAKE_TIMEOUT_MS)
    timer.unref()

    clientSocket.once('error', cleanup)
    clientSocket.once('close', cleanup)
    upstream.once('error', cleanup)
    upstream.once('close', cleanup)

    const reqHeaders = sanitizeUpstreamHeaders(request.headers, targetHostHeader, {
      keepWebSocketHeaders: true,
    })
    upstream.write(serializeHeaders(`GET ${validation.target} HTTP/1.1`, reqHeaders))

    const onData = (chunk: Buffer) => {
      try {
        if (handshakeDone) return
        buffer = Buffer.concat([buffer, chunk])
        const sepIdx = buffer.indexOf('\r\n\r\n')
        if (sepIdx === -1) {
          if (buffer.byteLength > MAX_WS_HEADER_BYTES) cleanup()
          return
        }
        if (sepIdx > MAX_WS_HEADER_BYTES) {
          cleanup()
          return
        }
        handshakeDone = true
        clearTimeout(timer)
        upstream.off('data', onData)
        const parsed = parseRawHttpResponseHead(buffer.subarray(0, sepIdx).toString('latin1'))
        if (!parsed) {
          cleanup()
          return
        }
        if (parsed.statusCode !== 101) {
          const errHeaders = sanitizeDownstreamHeaders(parsed.headers, entry.port, previewOrigin, {
            keepUpgradeHeaders: false,
          })
          delete errHeaders['content-length']
          if (!clientSocket.destroyed) {
            clientSocket.end(
              serializeHeaders(parsed.statusLine, {
                ...errHeaders,
                connection: 'close',
                'content-length': '0',
              })
            )
          }
          upstream.destroy()
          return
        }
        const sanitized = sanitizeDownstreamHeaders(parsed.headers, entry.port, previewOrigin, {
          keepUpgradeHeaders: true,
        })
        const rest = buffer.subarray(sepIdx + 4)
        clientSocket.write(serializeHeaders(parsed.statusLine, sanitized))
        if (rest.byteLength > 0) clientSocket.write(rest)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
        if (head.byteLength > 0) upstream.write(head)
      } catch {
        cleanup()
      }
    }
    upstream.on('data', onData)
  } finally {
    if (!handedOff) deps.activeTunnels.delete(clientSocket)
  }
}
