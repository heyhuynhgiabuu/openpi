import type { LookupAddress } from 'node:dns'
import http from 'node:http'
import net from 'node:net'
import type { PermissionRule } from '../../src/lib/permissionTypes'
import { createPinnedLookup, EgressSsrfError } from './egressIpGuard'
import { evaluateEgressHost, type UpstreamProxyEndpoint } from './egressPolicy'
import { sanitizeHeaderToken } from './egressProxyConnect'

const HTTP_TIMEOUT_MS = 30_000
const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  'proxy-authorization',
  'proxy-connection',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
])

export interface HttpProxyRequestContext {
  req: http.IncomingMessage
  res: http.ServerResponse
  getRules: () => readonly PermissionRule[]
  resolveUpstream: (
    host: string,
    port: number
  ) => { ok: true; proxy: UpstreamProxyEndpoint | null } | { ok: false; reason: string }
  resolvePublicHost: (host: string) => Promise<LookupAddress[]>
  connectTcp?: (options: net.NetConnectOpts) => net.Socket
  trackSocket: (socket: net.Socket) => void
  onBlocked: (host: string, port: number, reason: string) => void
}

function buildForwardedHeaders(
  incoming: http.IncomingHttpHeaders,
  hostHeader: string
): Record<string, string | string[]> {
  const drop = new Set<string>(HOP_BY_HOP_HEADERS)
  const conn = incoming.connection
  if (typeof conn === 'string') {
    for (const part of conn.split(',')) {
      const name = part.trim().toLowerCase()
      if (name) drop.add(name)
    }
  }
  const out: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue
    if (drop.has(key.toLowerCase())) continue
    out[key] = value
  }
  out.host = hostHeader
  return out
}

export async function forwardHttpProxyRequest(ctx: HttpProxyRequestContext): Promise<void> {
  const { req, res } = ctx
  const rawUrl = req.url ?? ''
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Absolute http:// proxy URL is required')
    return
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Only plain http:// proxy requests without embedded credentials are supported')
    return
  }
  const port = parsed.port ? Number(parsed.port) : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Invalid destination port')
    return
  }

  const decision = evaluateEgressHost(parsed.hostname, port, ctx.getRules())
  if (!decision.allowed) {
    ctx.onBlocked(decision.host, port, decision.reason)
    res.writeHead(403, {
      'X-OpenPi-Blocked-Host': sanitizeHeaderToken(decision.host),
      'Content-Type': 'text/plain; charset=utf-8',
      Connection: 'close',
    })
    res.end(`Blocked outbound request to ${decision.host}:${port} (${decision.reason})`)
    return
  }

  const upstreamChoice = ctx.resolveUpstream(decision.host, port)
  if (!upstreamChoice.ok) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
    res.end(upstreamChoice.reason)
    return
  }

  const headers = buildForwardedHeaders(req.headers, parsed.host)
  let reqOptions: http.RequestOptions
  if (upstreamChoice.proxy) {
    if (upstreamChoice.proxy.proxyAuthorization) {
      headers['proxy-authorization'] = upstreamChoice.proxy.proxyAuthorization
    }
    reqOptions = {
      host: upstreamChoice.proxy.hostname,
      port: upstreamChoice.proxy.port,
      method: req.method,
      path: `${parsed.origin}${parsed.pathname}${parsed.search}`,
      headers,
      agent: false,
    }
  } else {
    let addrs: LookupAddress[]
    try {
      addrs = await ctx.resolvePublicHost(decision.host)
    } catch (error) {
      if (req.destroyed || res.destroyed) return
      if (error instanceof EgressSsrfError) {
        ctx.onBlocked(decision.host, port, error.message)
        res.writeHead(403, {
          'X-OpenPi-Blocked-Host': sanitizeHeaderToken(decision.host),
          'Content-Type': 'text/plain; charset=utf-8',
          Connection: 'close',
        })
        res.end(`Blocked outbound request to ${decision.host}:${port} (${error.message})`)
        return
      }
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
      res.end(`DNS lookup failed for ${decision.host}`)
      return
    }
    if (req.destroyed || res.destroyed) return
    const dialTcp = ctx.connectTcp ?? net.connect
    // Do NOT pass `agent: false` here: in Node `http.request`, `agent: false` creates an
    // internal Agent whose own `createConnection` ignores request-level `createConnection`,
    // bypassing DNS pinning. Omitting `agent` uses `createConnection` directly without pooling.
    reqOptions = {
      host: decision.host,
      port,
      method: req.method,
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      createConnection: () =>
        dialTcp({
          host: decision.host,
          port,
          lookup: createPinnedLookup(addrs),
          autoSelectFamily: true,
        }),
    }
  }

  const upstreamReq = http.request(reqOptions, (upstreamRes) => {
    if (res.destroyed) {
      upstreamRes.resume()
      return
    }
    const resHeaders: http.OutgoingHttpHeaders = {}
    for (const [key, value] of Object.entries(upstreamRes.headers)) {
      if (value === undefined) continue
      const lower = key.toLowerCase()
      if (
        lower === 'proxy-connection' ||
        lower === 'keep-alive' ||
        lower === 'te' ||
        lower === 'trailer' ||
        lower === 'upgrade' ||
        lower === 'transfer-encoding'
      ) {
        continue
      }
      resHeaders[key] = value
    }
    upstreamRes.on('error', () => {
      if (!res.destroyed) res.destroy()
    })
    upstreamRes.on('close', () => {
      if (!upstreamRes.complete && !res.destroyed) res.destroy()
    })
    res.writeHead(upstreamRes.statusCode ?? 502, resHeaders)
    upstreamRes.pipe(res)
  })
  upstreamReq.on('socket', (sock) => ctx.trackSocket(sock))
  upstreamReq.setTimeout(HTTP_TIMEOUT_MS, () => upstreamReq.destroy(new Error('Upstream timeout')))
  upstreamReq.on('error', () => {
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
      res.end(`Upstream request failed for ${decision.host}`)
    } else if (!res.destroyed) {
      res.destroy()
    }
  })
  req.on('aborted', () => upstreamReq.destroy())
  res.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy()
  })
  req.pipe(upstreamReq)
}
