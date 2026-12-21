import type { IncomingMessage } from 'node:http'

export interface OriginCheckOptions {
  readonly allowedOrigins?: ReadonlySet<string>
  readonly trustProxy?: boolean
  readonly isUnixSocket?: boolean
}

function firstForwardedProto(request: IncomingMessage): 'http' | 'https' | null {
  const raw = request.headers['x-forwarded-proto']
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string') return null
  const token = header.split(',')[0]?.trim().toLowerCase()
  if (token === 'https' || token === 'http') return token
  return null
}

/**
 * Validate CSRF Origin on mutating HTTP requests.
 *
 * Security invariants:
 * - Never trusts `X-Forwarded-Host`.
 * - Ignores `X-Forwarded-Proto` unless `trustProxy === true`, and accepts strictly `http`/`https`.
 * - Allows missing `Origin` only on Unix domain sockets (still bearer-authenticated) or when
 *   `Sec-Fetch-Site: same-origin` is present on TCP.
 */
export function checkRequestOrigin(
  request: IncomingMessage,
  options: OriginCheckOptions = {}
): string | null {
  const rawOrigin = request.headers.origin
  if (typeof rawOrigin === 'string' && rawOrigin.length > 0) {
    let parsedOrigin: string
    try {
      const parsed = new URL(rawOrigin)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'forbidden_origin'
      parsedOrigin = parsed.origin
    } catch {
      return 'forbidden_origin'
    }
    if (options.allowedOrigins?.has(parsedOrigin)) return null
    const host = request.headers.host
    if (!host) return 'forbidden_origin'
    const proto = options.trustProxy === true ? (firstForwardedProto(request) ?? 'http') : 'http'
    return parsedOrigin === `${proto}://${host}` ? null : 'forbidden_origin'
  }
  if (options.isUnixSocket === true) return null
  const fetchSite = request.headers['sec-fetch-site']
  if (fetchSite === 'same-origin') return null
  return 'forbidden_origin'
}
