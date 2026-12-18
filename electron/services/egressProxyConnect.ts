import type { LookupAddress } from 'node:dns'
import net from 'node:net'
import { createPinnedLookup, EgressSsrfError } from './egressIpGuard'
import type { UpstreamProxyEndpoint } from './egressPolicy'

const CONNECT_TIMEOUT_MS = 15_000
const MAX_UPSTREAM_HEADER_BYTES = 16_384

export interface ConnectTunnelContext {
  clientSocket: net.Socket
  head: Buffer
  host: string
  port: number
  upstream: UpstreamProxyEndpoint | null
  trackSocket: (socket: net.Socket) => void
  resolvePublicHost: (host: string) => Promise<LookupAddress[]>
  connectTcp?: (options: net.NetConnectOpts) => net.Socket
  onBlocked: (host: string, port: number, reason: string) => void
}

export function parseConnectAuthority(rawUrl: string): { host: string; port: number } | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\s\r\n\0/@]/.test(trimmed)) return null
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']')
    if (closeIdx === -1 || trimmed[closeIdx + 1] !== ':') return null
    const host = trimmed.slice(0, closeIdx + 1)
    const portStr = trimmed.slice(closeIdx + 2)
    if (!/^\d{1,5}$/.test(portStr)) return null
    const port = Number(portStr)
    return port >= 1 && port <= 65535 ? { host, port } : null
  }
  const colonIdx = trimmed.lastIndexOf(':')
  if (colonIdx <= 0 || trimmed.indexOf(':') !== colonIdx) return null
  const host = trimmed.slice(0, colonIdx)
  const portStr = trimmed.slice(colonIdx + 1)
  if (!/^\d{1,5}$/.test(portStr)) return null
  const port = Number(portStr)
  return port >= 1 && port <= 65535 ? { host, port } : null
}

export function sanitizeHeaderToken(value: string): string {
  return value.replace(/[\r\n\0]/g, '')
}

export function writeRawHttpError(
  socket: net.Socket,
  statusLine: string,
  body: string,
  extraHeaders: ReadonlyArray<readonly [string, string]> = []
): void {
  if (socket.destroyed || !socket.writable) return
  const payload = Buffer.from(body, 'utf8')
  const headers = [
    `HTTP/1.1 ${statusLine}`,
    ...extraHeaders.map(([k, v]) => `${k}: ${sanitizeHeaderToken(v)}`),
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${payload.length}`,
    'Connection: close',
    '',
    '',
  ].join('\r\n')
  socket.end(Buffer.concat([Buffer.from(headers, 'utf8'), payload]))
}

function wireBidirectionalTunnel(
  clientSocket: net.Socket,
  upstreamSocket: net.Socket,
  clientHead: Buffer,
  upstreamLeftover?: Buffer
): void {
  const closeBoth = (): void => {
    if (!clientSocket.destroyed) clientSocket.destroy()
    if (!upstreamSocket.destroyed) upstreamSocket.destroy()
  }
  clientSocket.on('error', closeBoth)
  upstreamSocket.on('error', closeBoth)
  clientSocket.on('close', () => {
    if (!upstreamSocket.destroyed) upstreamSocket.destroy()
  })
  upstreamSocket.on('close', () => {
    if (!clientSocket.destroyed) clientSocket.destroy()
  })
  clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
  if (upstreamLeftover && upstreamLeftover.length > 0) clientSocket.write(upstreamLeftover)
  if (clientHead.length > 0) upstreamSocket.write(clientHead)
  clientSocket.pipe(upstreamSocket)
  upstreamSocket.pipe(clientSocket)
}

function openChainedConnect(ctx: ConnectTunnelContext, proxy: UpstreamProxyEndpoint): void {
  const upstream = net.connect({ host: proxy.hostname, port: proxy.port })
  ctx.trackSocket(upstream)
  let settled = false
  let buffered = Buffer.alloc(0)
  const fail = (statusLine: string, body: string): void => {
    if (settled) return
    settled = true
    upstream.setTimeout(0)
    writeRawHttpError(ctx.clientSocket, statusLine, body)
    upstream.destroy()
  }

  upstream.setTimeout(CONNECT_TIMEOUT_MS, () => fail('504 Gateway Timeout', 'Upstream timeout'))
  upstream.on('error', () => fail('502 Bad Gateway', 'Upstream proxy connection failed'))
  upstream.once('close', () => fail('502 Bad Gateway', 'Upstream proxy closed before CONNECT'))
  ctx.clientSocket.once('close', () => {
    if (!settled && !upstream.destroyed) upstream.destroy()
  })

  upstream.once('connect', () => {
    if (ctx.clientSocket.destroyed) {
      upstream.destroy()
      return
    }
    const authority = `${ctx.host}:${ctx.port}`
    const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`]
    if (proxy.proxyAuthorization) {
      lines.push(`Proxy-Authorization: ${proxy.proxyAuthorization}`)
    }
    lines.push('', '')
    upstream.write(lines.join('\r\n'))
  })

  const onData = (chunk: Buffer): void => {
    if (settled) return
    buffered = Buffer.concat([buffered, chunk])
    const sep = buffered.indexOf('\r\n\r\n')
    if (sep === -1) {
      if (buffered.length > MAX_UPSTREAM_HEADER_BYTES) {
        fail('502 Bad Gateway', 'Upstream proxy response headers too large')
      }
      return
    }
    upstream.off('data', onData)
    const headerText = buffered.subarray(0, sep).toString('latin1')
    const firstLine = headerText.split('\r\n', 1)[0] ?? ''
    const match = /^HTTP\/1\.[01]\s+(\d{3})(?:\s|$)/.exec(firstLine)
    if (!match || match[1] !== '200') {
      fail(
        '502 Bad Gateway',
        `Upstream proxy rejected CONNECT (${firstLine || 'invalid response'})`
      )
      return
    }
    settled = true
    upstream.setTimeout(0)
    if (ctx.clientSocket.destroyed) {
      upstream.destroy()
      return
    }
    wireBidirectionalTunnel(ctx.clientSocket, upstream, ctx.head, buffered.subarray(sep + 4))
  }
  upstream.on('data', onData)
}

export async function handleAllowedConnect(ctx: ConnectTunnelContext): Promise<void> {
  if (ctx.upstream) {
    openChainedConnect(ctx, ctx.upstream)
    return
  }

  let addrs: LookupAddress[]
  try {
    addrs = await ctx.resolvePublicHost(ctx.host)
  } catch (error) {
    if (error instanceof EgressSsrfError) {
      ctx.onBlocked(ctx.host, ctx.port, error.message)
      writeRawHttpError(
        ctx.clientSocket,
        '403 Forbidden',
        `Blocked ${ctx.host}: ${error.message}`,
        [['X-OpenPi-Blocked-Host', ctx.host]]
      )
      return
    }
    writeRawHttpError(ctx.clientSocket, '502 Bad Gateway', `DNS lookup failed for ${ctx.host}`)
    return
  }

  if (ctx.clientSocket.destroyed) return
  const dialTcp = ctx.connectTcp ?? net.connect
  const upstream = dialTcp({
    host: ctx.host,
    port: ctx.port,
    lookup: createPinnedLookup(addrs),
    autoSelectFamily: true,
  })
  ctx.trackSocket(upstream)

  let connected = false
  upstream.setTimeout(CONNECT_TIMEOUT_MS, () => {
    if (!connected) {
      writeRawHttpError(ctx.clientSocket, '504 Gateway Timeout', 'Upstream connect timeout')
      upstream.destroy()
    }
  })
  upstream.on('error', () => {
    if (!connected) {
      writeRawHttpError(
        ctx.clientSocket,
        '502 Bad Gateway',
        `Upstream connect failed for ${ctx.host}`
      )
      upstream.destroy()
      return
    }
    if (!ctx.clientSocket.destroyed) ctx.clientSocket.destroy()
  })
  ctx.clientSocket.once('close', () => {
    if (!connected && !upstream.destroyed) upstream.destroy()
  })
  upstream.once('connect', () => {
    connected = true
    upstream.setTimeout(0)
    if (ctx.clientSocket.destroyed) {
      upstream.destroy()
      return
    }
    wireBidirectionalTunnel(ctx.clientSocket, upstream, ctx.head)
  })
}
