import type { IncomingMessage } from 'node:http'

export interface OriginCheckOptions {
  readonly allowedOrigins?: ReadonlySet<string>
  readonly trustProxy?: boolean
  readonly isUnixSocket?: boolean
  readonly expectedHosts?: ReadonlySet<string> | null
}

const LOOPBACK_BIND_ADDRESSES = new Set([
  '127.0.0.1',
  '::ffff:127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
])
const WILDCARD_BIND_ADDRESSES = new Set(['0.0.0.0', '::', '[::]', ''])

/**
 * Computes accepted HTTP `Host` header values for a bound TCP socket.
 * Returns `null` for wildcard binds (`0.0.0.0` / `::`), where LAN/tailnet
 * clients legitimately connect via arbitrary interface IPs or local names.
 */
export function buildExpectedHostHeaders(
  host: string,
  port: number,
  allowedOrigins?: readonly string[],
  configuredHost?: string
): Set<string> | null {
  const normalized = host.trim().toLowerCase()
  if (WILDCARD_BIND_ADDRESSES.has(normalized)) return null
  const hosts = new Set<string>()
  const add = (hostname: string): void => {
    hosts.add(`${hostname}:${port}`)
    if (port === 80 || port === 443) hosts.add(hostname)
  }
  const addHostOrLoopback = (candidate: string): void => {
    if (LOOPBACK_BIND_ADDRESSES.has(candidate)) {
      add('127.0.0.1')
      add('localhost')
      add('[::1]')
      return
    }
    const formatted =
      candidate.includes(':') && !candidate.startsWith('[') ? `[${candidate}]` : candidate
    add(formatted)
  }
  addHostOrLoopback(normalized)
  const extra = configuredHost?.trim().toLowerCase()
  if (extra && extra !== normalized && !WILDCARD_BIND_ADDRESSES.has(extra)) {
    addHostOrLoopback(extra)
  }
  for (const origin of allowedOrigins ?? []) {
    try {
      const parsed = new URL(origin)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        hosts.add(parsed.host.toLowerCase())
      }
    } catch {
      // Ignore malformed origins; bind normalization validates explicit allowlists.
    }
  }
  return hosts
}

export function firstForwardedProto(request: IncomingMessage): 'http' | 'https' | null {
  const raw = request.headers['x-forwarded-proto']
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string') return null
  const token = header.split(',')[0]?.trim().toLowerCase()
  if (token === 'https' || token === 'http') return token
  return null
}

export function checkRequestHost(
  request: IncomingMessage,
  options: OriginCheckOptions = {}
): string | null {
  if (options.trustProxy === true || options.isUnixSocket === true || !options.expectedHosts) {
    return null
  }
  const host = request.headers.host?.trim().toLowerCase()
  if (!host || !options.expectedHosts.has(host)) return 'forbidden_host'
  return null
}

/**
 * Validate CSRF Origin and bound `Host` header on mutating HTTP requests.
 *
 * Security invariants:
 * - Never trusts `X-Forwarded-Host`.
 * - Ignores `X-Forwarded-Proto` unless `trustProxy === true`, and accepts strictly `http`/`https`.
 * - When `expectedHosts` is set (non-wildcard direct TCP bind, `trustProxy` off), rejects
 *   mismatched `Host` headers even if `Origin` echoes the attacker's `Host` (DNS rebinding).
 * - Allows missing `Origin` only on Unix domain sockets (still bearer-authenticated) or when
 *   `Sec-Fetch-Site: same-origin` is present on TCP.
 */
export function checkRequestOrigin(
  request: IncomingMessage,
  options: OriginCheckOptions = {}
): string | null {
  const rawOrigin = request.headers.origin
  let parsedOrigin: string | null = null
  let parsedOriginHost: string | null = null
  if (typeof rawOrigin === 'string' && rawOrigin.length > 0) {
    try {
      const parsed = new URL(rawOrigin)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'forbidden_origin'
      parsedOrigin = parsed.origin
      parsedOriginHost = parsed.host.toLowerCase()
    } catch {
      return 'forbidden_origin'
    }
  }
  const host = request.headers.host?.trim().toLowerCase()
  const isExplicitlyAllowed =
    parsedOrigin !== null && Boolean(options.allowedOrigins?.has(parsedOrigin))
  const hostAllowed =
    options.trustProxy === true ||
    options.isUnixSocket === true ||
    !options.expectedHosts ||
    (host !== undefined && options.expectedHosts.has(host)) ||
    (isExplicitlyAllowed && host !== undefined && host === parsedOriginHost)
  if (!hostAllowed) {
    return 'forbidden_origin'
  }
  if (parsedOrigin !== null) {
    if (isExplicitlyAllowed) return null
    if (!host) return 'forbidden_origin'
    const proto = options.trustProxy === true ? (firstForwardedProto(request) ?? 'http') : 'http'
    return parsedOrigin === `${proto}://${host}` ? null : 'forbidden_origin'
  }
  if (options.isUnixSocket === true) return null
  const fetchSite = request.headers['sec-fetch-site']
  if (fetchSite === 'same-origin') return null
  return 'forbidden_origin'
}
