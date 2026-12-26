import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http'
import { hasControlChars } from './cliFlags'
import { isValidDevPreviewSlug } from './devPreviewStore'

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const WS_KEY_RE = /^[A-Za-z0-9+/]{22}==$/
const BAD_HEADER_VALUE_RE = /[\r\n]/

const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const UPSTREAM_STRIP_HEADERS: ReadonlySet<string> = new Set([
  'cookie',
  'authorization',
  'cf-connecting-ip',
  'cf-ray',
  'cf-ipcountry',
  'cf-visitor',
  'cf-worker',
  'x-real-ip',
  'forwarded',
  'true-client-ip',
])

const DOWNSTREAM_STRIP_HEADERS: ReadonlySet<string> = new Set([
  'strict-transport-security',
  'alt-svc',
])

export function buildPreviewOrigin(slug: string, baseDomain: string, previewPort: number): string {
  if (baseDomain === 'localhost') return `http://p-${slug}.localhost:${previewPort}`
  return `https://p-${slug}.${baseDomain}`
}

export function parsePreviewHostSlug(
  hostHeader: string | undefined,
  baseDomain: string
): { readonly slug: string; readonly normalizedHost: string } | null {
  if (!hostHeader) return null
  const trimmed = hostHeader.trim().toLowerCase()
  if (!trimmed || BAD_HEADER_VALUE_RE.test(trimmed)) return null
  let hostname = trimmed
  const colonIdx = trimmed.lastIndexOf(':')
  if (colonIdx !== -1) {
    const portPart = trimmed.slice(colonIdx + 1)
    if (!/^\d{1,5}$/.test(portPart)) return null
    hostname = trimmed.slice(0, colonIdx)
  }
  const suffix = `.${baseDomain.toLowerCase()}`
  if (!hostname.endsWith(suffix)) return null
  const label = hostname.slice(0, -suffix.length)
  if (!label.startsWith('p-') || label.includes('.')) return null
  const slug = label.slice(2)
  if (!isValidDevPreviewSlug(slug)) return null
  return { slug, normalizedHost: trimmed }
}

function collectConnectionTokens(raw: string | string[] | undefined): ReadonlySet<string> {
  const tokens = new Set<string>()
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []
  for (const part of parts) {
    for (const token of part.split(',')) {
      const normalized = token.trim().toLowerCase()
      if (normalized) tokens.add(normalized)
    }
  }
  return tokens
}

function isSafeHeaderValue(value: string | readonly string[] | undefined): boolean {
  if (value === undefined) return false
  const ok = (s: unknown): s is string =>
    typeof s === 'string' && !BAD_HEADER_VALUE_RE.test(s) && !s.includes('\0')
  return typeof value === 'string' ? ok(value) : Array.isArray(value) && value.every(ok)
}

function shouldStripUpstreamHeader(name: string, connectionTokens: ReadonlySet<string>): boolean {
  if (HOP_BY_HOP_HEADERS.has(name) || connectionTokens.has(name)) return true
  if (UPSTREAM_STRIP_HEADERS.has(name)) return true
  if (
    name.startsWith('cf-access-') ||
    name.startsWith('x-forwarded-') ||
    name.startsWith('proxy-')
  ) {
    return true
  }
  return false
}

export function sanitizeUpstreamHeaders(
  rawHeaders: IncomingHttpHeaders,
  targetHostHeader: string,
  options: { readonly keepWebSocketHeaders?: boolean } = {}
): Record<string, string | string[]> {
  const connectionTokens = collectConnectionTokens(rawHeaders.connection)
  const out: Record<string, string | string[]> = {}
  const hadOrigin = typeof rawHeaders.origin === 'string' && rawHeaders.origin.trim().length > 0

  for (const [rawName, rawValue] of Object.entries(rawHeaders)) {
    const name = rawName.toLowerCase()
    if (!HEADER_NAME_RE.test(name) || rawValue === undefined || !isSafeHeaderValue(rawValue)) {
      continue
    }
    if (name === 'host' || name === 'origin') continue
    if (options.keepWebSocketHeaders && name.startsWith('sec-websocket-')) {
      out[name] = Array.isArray(rawValue) ? [...rawValue] : rawValue
      continue
    }
    if (shouldStripUpstreamHeader(name, connectionTokens)) continue
    out[name] = Array.isArray(rawValue) ? [...rawValue] : rawValue
  }

  out.host = targetHostHeader
  if (hadOrigin) out.origin = `http://${targetHostHeader}`
  if (options.keepWebSocketHeaders) {
    out.connection = 'Upgrade'
    out.upgrade = 'websocket'
  }
  return out
}

/**
 * Strips all `Domain` attributes from a `Set-Cookie` header using RFC 6265 `;`-delimited
 * attribute parsing (never regex), leaving the `name=value` pair untouched.
 */
export function sanitizeSetCookieValue(cookieLine: string): string {
  const firstSemi = cookieLine.indexOf(';')
  if (firstSemi === -1) return cookieLine
  const pair = cookieLine.slice(0, firstSemi)
  const attrParts = cookieLine.slice(firstSemi + 1).split(';')
  const kept: string[] = []
  for (const rawAttr of attrParts) {
    const trimmed = rawAttr.trim()
    if (!trimmed) continue
    const eqIdx = trimmed.indexOf('=')
    const attrName = (eqIdx === -1 ? trimmed : trimmed.slice(0, eqIdx)).trim().toLowerCase()
    if (attrName === 'domain') continue
    kept.push(trimmed)
  }
  return kept.length > 0 ? `${pair}; ${kept.join('; ')}` : pair
}

export function rewriteLoopbackLocation(
  location: string,
  targetPort: number,
  previewOrigin: string
): string {
  const trimmed = location.trim()
  if (!trimmed || BAD_HEADER_VALUE_RE.test(trimmed)) return location
  let candidate: URL
  try {
    if (trimmed.startsWith('//')) {
      candidate = new URL(`http:${trimmed}`)
    } else if (/^https?:\/\//i.test(trimmed)) {
      candidate = new URL(trimmed)
    } else {
      return location
    }
  } catch {
    return location
  }
  if (candidate.protocol !== 'http:') return location
  const host = candidate.hostname.toLowerCase()
  const isLoopback =
    host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  const effectivePort = candidate.port ? Number(candidate.port) : 80
  if (!isLoopback || effectivePort !== targetPort) return location
  const safePath = candidate.pathname.startsWith('/')
    ? candidate.pathname
    : `/${candidate.pathname}`
  return `${previewOrigin}${safePath}${candidate.search}${candidate.hash}`
}

export function sanitizeDownstreamHeaders(
  rawHeaders: IncomingHttpHeaders,
  targetPort: number,
  previewOrigin: string,
  options: { readonly keepUpgradeHeaders?: boolean } = {}
): OutgoingHttpHeaders {
  const connectionTokens = collectConnectionTokens(rawHeaders.connection)
  const out: OutgoingHttpHeaders = {}
  for (const [rawName, rawValue] of Object.entries(rawHeaders)) {
    const name = rawName.toLowerCase()
    if (!HEADER_NAME_RE.test(name) || rawValue === undefined || !isSafeHeaderValue(rawValue)) {
      continue
    }
    if (DOWNSTREAM_STRIP_HEADERS.has(name)) continue
    if (
      !options.keepUpgradeHeaders &&
      (HOP_BY_HOP_HEADERS.has(name) || connectionTokens.has(name))
    ) {
      continue
    }
    if (name === 'set-cookie') {
      const list = Array.isArray(rawValue) ? rawValue : [rawValue]
      out['set-cookie'] = list.map(sanitizeSetCookieValue)
      continue
    }
    if (name === 'location') {
      const loc = Array.isArray(rawValue) ? rawValue[0] : rawValue
      if (loc !== undefined) out.location = rewriteLoopbackLocation(loc, targetPort, previewOrigin)
      continue
    }
    out[name] = Array.isArray(rawValue) ? [...rawValue] : rawValue
  }
  return out
}

export function validatePreviewRequestTarget(rawUrl: string | undefined): string | null {
  const target = rawUrl ?? '/'
  if (
    !target.startsWith('/') ||
    target.startsWith('//') ||
    /\s/.test(target) ||
    hasControlChars(target)
  ) {
    return null
  }
  return target
}

export function checkPreviewHttpOrigin(
  request: IncomingMessage,
  expectedOrigin: string
): { readonly ok: true } | { readonly ok: false; readonly status: 403; readonly error: string } {
  const method = (request.method ?? 'GET').toUpperCase()
  const rawOrigin = request.headers.origin
  if (rawOrigin !== undefined) {
    if (
      typeof rawOrigin !== 'string' ||
      rawOrigin.trim().toLowerCase() !== expectedOrigin.toLowerCase()
    ) {
      return { ok: false, status: 403, error: 'origin_mismatch' }
    }
  }
  const rawSite = request.headers['sec-fetch-site']
  if (typeof rawSite === 'string') {
    const site = rawSite.trim().toLowerCase()
    if (site && site !== 'same-origin' && site !== 'none') {
      const mode =
        typeof request.headers['sec-fetch-mode'] === 'string'
          ? request.headers['sec-fetch-mode'].trim().toLowerCase()
          : ''
      const isSafeTopLevelNav = (method === 'GET' || method === 'HEAD') && mode === 'navigate'
      if (!isSafeTopLevelNav) {
        return { ok: false, status: 403, error: 'cross_site_forbidden' }
      }
    }
  }
  return { ok: true }
}

export function validateWsUpgradeRequest(
  request: IncomingMessage,
  expectedOrigin: string
):
  | { readonly ok: true; readonly target: string }
  | { readonly ok: false; readonly status: number; readonly error: string } {
  if (request.method !== 'GET') return { ok: false, status: 405, error: 'method_not_allowed' }
  const target = validatePreviewRequestTarget(request.url)
  if (!target) return { ok: false, status: 400, error: 'invalid_request_target' }
  if (request.headers['transfer-encoding'] !== undefined) {
    return { ok: false, status: 400, error: 'invalid_upgrade_body' }
  }
  const contentLength = request.headers['content-length']
  if (contentLength !== undefined && contentLength.trim() !== '0') {
    return { ok: false, status: 400, error: 'invalid_upgrade_body' }
  }
  const upgrade = request.headers.upgrade
  if (typeof upgrade !== 'string' || upgrade.trim().toLowerCase() !== 'websocket') {
    return { ok: false, status: 400, error: 'invalid_upgrade' }
  }
  const connTokens = collectConnectionTokens(request.headers.connection)
  if (!connTokens.has('upgrade')) return { ok: false, status: 400, error: 'invalid_upgrade' }
  if (request.headers['sec-websocket-version']?.trim() !== '13') {
    return { ok: false, status: 400, error: 'unsupported_websocket_version' }
  }
  const wsKey = request.headers['sec-websocket-key']
  if (typeof wsKey !== 'string' || !WS_KEY_RE.test(wsKey.trim())) {
    return { ok: false, status: 400, error: 'invalid_websocket_key' }
  }
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin.trim().toLowerCase() !== expectedOrigin.toLowerCase()) {
    return { ok: false, status: 403, error: 'origin_mismatch' }
  }
  return { ok: true, target }
}
