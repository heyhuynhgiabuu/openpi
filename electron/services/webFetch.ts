import type { LookupAddress } from 'node:dns'
import { isIpLiteralHost, resolveAndValidatePublicHost, type HostLookupFn } from './egressIpGuard'
import { htmlToMarkdown, stripControlAndAnsi, wrapUntrustedWebContent } from './webHtml'
import { pinnedHttpRequest, type PinnedHttpResponse } from './webHttp'

const ALLOWED_PORTS = new Set([80, 443])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5
const DEFAULT_MAX_CHARS = 50_000

export interface ParsedWebFetchUrl {
  url: URL
  host: string
  port: number
}

export type WebFetchResult =
  | {
      ok: true
      url: string
      status: number
      contentType: string
      redirected: boolean
      targetUrl?: string
      text: string
    }
  | {
      ok: false
      url: string
      blocked?: boolean
      message: string
    }

export interface WebFetchOptions {
  maxChars?: number
  timeoutMs?: number
  signal?: AbortSignal
  lookupFn?: HostLookupFn
  env?: NodeJS.ProcessEnv
  /** Optional single-hop transport seam for deterministic unit tests (never bypasses URL/DNS checks). */
  requestOnce?: (url: URL, signal?: AbortSignal) => Promise<PinnedHttpResponse>
}

export function parseWebFetchUrl(
  rawUrl: string
): { ok: true; value: ParsedWebFetchUrl } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { ok: false, reason: 'URL must not be empty.' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'Invalid URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Unsupported URL scheme "${parsed.protocol}" (use http/https).` }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URLs with embedded credentials are not allowed.' }
  }
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
  if (!ALLOWED_PORTS.has(port)) {
    return { ok: false, reason: `Port ${port} is not allowed (only 80 and 443 are permitted).` }
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  if (!host || isIpLiteralHost(host)) {
    return { ok: false, reason: 'IP literal URLs are not allowed; use a public DNS hostname.' }
  }
  return { ok: true, value: { url: parsed, host, port } }
}

function parseContentType(header: string | string[] | undefined): {
  mime: string
  charset: string
} {
  const raw = Array.isArray(header) ? (header[0] ?? '') : (header ?? '')
  const [mimePart, ...params] = raw.split(';')
  const mime = (mimePart ?? '').trim().toLowerCase() || 'application/octet-stream'
  let charset = 'utf-8'
  for (const param of params) {
    const match = /^\s*charset\s*=\s*"?([^"\s;]+)"?/i.exec(param)
    if (match?.[1]) {
      charset = match[1].trim()
      break
    }
  }
  return { mime, charset }
}

function isSupportedTextMime(mime: string): boolean {
  if (mime.startsWith('text/')) return true
  return (
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime === 'application/xml' ||
    mime.endsWith('+xml') ||
    mime === 'application/xhtml+xml' ||
    mime === 'application/javascript' ||
    mime === 'application/x-javascript'
  )
}

function decodeBodyText(buf: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset).decode(buf)
  } catch {
    return new TextDecoder('utf-8').decode(buf)
  }
}

export async function fetchWebUrl(
  rawUrl: string,
  options: WebFetchOptions = {}
): Promise<WebFetchResult> {
  const initial = parseWebFetchUrl(rawUrl)
  if (!initial.ok) {
    return { ok: false, url: rawUrl, blocked: true, message: initial.reason }
  }

  let current = initial.value
  const resolveHost = (host: string): Promise<LookupAddress[]> =>
    resolveAndValidatePublicHost(host, options.lookupFn)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: PinnedHttpResponse
    try {
      if (options.requestOnce) {
        await resolveHost(current.host)
        response = await options.requestOnce(current.url, options.signal)
      } else {
        response = await pinnedHttpRequest({
          method: 'GET',
          url: current.url,
          headers: {
            Accept:
              'text/html,application/xhtml+xml,text/markdown,text/plain,application/json;q=0.9,*/*;q=0.1',
          },
          timeoutMs: options.timeoutMs,
          signal: options.signal,
          resolveHost,
          env: options.env,
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, url: current.url.href, message: stripControlAndAnsi(message) }
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const locHeader = response.headers.location
      const rawLocation = Array.isArray(locHeader) ? locHeader[0] : locHeader
      if (!rawLocation) {
        return {
          ok: false,
          url: current.url.href,
          message: `HTTP ${response.status} redirect missing Location header.`,
        }
      }
      let nextUrl: URL
      try {
        nextUrl = new URL(rawLocation, current.url)
      } catch {
        return {
          ok: false,
          url: current.url.href,
          message: `HTTP ${response.status} redirect has invalid Location header.`,
        }
      }
      const next = parseWebFetchUrl(nextUrl.href)
      if (!next.ok) {
        return {
          ok: false,
          url: current.url.href,
          blocked: true,
          message: `Blocked redirect target: ${next.reason}`,
        }
      }
      if (current.url.protocol === 'https:' && next.value.url.protocol === 'http:') {
        return {
          ok: false,
          url: current.url.href,
          blocked: true,
          message: 'Blocked insecure redirect downgrade from https to http.',
        }
      }
      if (next.value.host !== current.host) {
        const safeTarget = stripControlAndAnsi(next.value.url.href)
        return {
          ok: true,
          url: current.url.href,
          status: response.status,
          contentType: 'text/plain',
          redirected: true,
          targetUrl: safeTarget,
          text: wrapUntrustedWebContent(
            { url: current.url.href, contentType: 'text/plain' },
            `Redirected (HTTP ${response.status}) to a different host: ${safeTarget}\nCall web_fetch on that URL to follow it (subject to host permissions).`
          ),
        }
      }
      if (hop === MAX_REDIRECTS) {
        return {
          ok: false,
          url: current.url.href,
          message: `Too many same-host redirects (limit: ${MAX_REDIRECTS}).`,
        }
      }
      current = next.value
      continue
    }

    const { mime, charset } = parseContentType(response.headers['content-type'])
    if (!isSupportedTextMime(mime)) {
      return {
        ok: false,
        url: current.url.href,
        message: `Unsupported binary or non-text content-type "${stripControlAndAnsi(mime)}" (${response.body.length} bytes, HTTP ${response.status}).`,
      }
    }

    const decoded = decodeBodyText(response.body, charset)
    const rendered =
      mime === 'text/html' || mime === 'application/xhtml+xml'
        ? htmlToMarkdown(decoded, current.url.href)
        : stripControlAndAnsi(decoded).trim()
    const header =
      response.status >= 400 ? `HTTP ${response.status} (${mime})\n\n${rendered}` : rendered
    const text = wrapUntrustedWebContent(
      { url: current.url.href, contentType: mime },
      header || '(empty response body)',
      options.maxChars ?? DEFAULT_MAX_CHARS
    )
    return {
      ok: true,
      url: current.url.href,
      status: response.status,
      contentType: mime,
      redirected: false,
      text,
    }
  }

  return {
    ok: false,
    url: current.url.href,
    message: `Too many same-host redirects (limit: ${MAX_REDIRECTS}).`,
  }
}
