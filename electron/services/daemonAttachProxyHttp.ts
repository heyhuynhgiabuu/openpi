import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type http from 'node:http'
import type { Duplex } from 'node:stream'

const FORWARDED_STRIP_HEADERS = new Set([
  'x-forwarded-proto',
  'x-forwarded-for',
  'x-forwarded-host',
  'forwarded',
])

export const PROXY_COOKIE_NAME = '__openpi_proxy'

export function checkAndStripCookie(
  rawCookie: string | string[] | undefined,
  expectedSecret: string
): { ok: boolean; stripped: string | null } {
  const joined = Array.isArray(rawCookie) ? rawCookie.join('; ') : (rawCookie ?? '')
  const kept: string[] = []
  let matched = false
  const expectedBuf = Buffer.from(expectedSecret, 'utf8')
  for (const part of joined.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq > 0 && trimmed.slice(0, eq).trim() === PROXY_COOKIE_NAME) {
      const candidateBuf = Buffer.from(trimmed.slice(eq + 1).trim(), 'utf8')
      if (
        candidateBuf.length === expectedBuf.length &&
        timingSafeEqual(candidateBuf, expectedBuf)
      ) {
        matched = true
      }
      continue
    }
    kept.push(trimmed)
  }
  return { ok: matched, stripped: kept.length > 0 ? kept.join('; ') : null }
}

export function parseOriginFormUrl(rawUrl: string, expectedOrigin: string): URL {
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.includes('\\')) {
    throw new Error('origin-form URL required')
  }
  const parsed = new URL(rawUrl, expectedOrigin)
  if (parsed.origin !== expectedOrigin) {
    throw new Error('origin-form URL required')
  }
  return parsed
}

function firstHeader(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function checkProxySecurity(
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

export function sanitizeHeaders(
  rawHeaders: IncomingMessage['headers'],
  targetHost: string,
  strippedCookie: string | null
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {}
  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = key.toLowerCase()
    if (value === undefined || FORWARDED_STRIP_HEADERS.has(lower) || lower === 'cookie') continue
    out[lower] = value
  }
  if (strippedCookie !== null) out.cookie = strippedCookie
  out.host = targetHost
  return out
}

export function sendForbidden(response: ServerResponse): void {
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

export function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.destroy()
  }
}

export function formatRawUpgradeRequest(
  request: IncomingMessage,
  expectedHost: string,
  requestTarget: string,
  strippedCookie: string | null
): string {
  const lines = [`${request.method ?? 'GET'} ${requestTarget} HTTP/1.1`]
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    const name = request.rawHeaders[i]
    const value = request.rawHeaders[i + 1]
    if (!name || value === undefined) continue
    const lower = name.toLowerCase()
    if (FORWARDED_STRIP_HEADERS.has(lower) || lower === 'host' || lower === 'cookie') continue
    lines.push(`${name}: ${value}`)
  }
  if (strippedCookie !== null) lines.push(`Cookie: ${strippedCookie}`)
  lines.push(`Host: ${expectedHost}`)
  return `${lines.join('\r\n')}\r\n\r\n`
}
