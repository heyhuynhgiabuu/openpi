import dns from 'node:dns'
import type { LookupAddress } from 'node:dns'
import { z } from 'zod'
import { EgressSsrfError, resolveAndValidatePublicHost, type HostLookupFn } from './egressIpGuard'
import { redact } from './secretRedact'
import { stripControlAndAnsi, wrapUntrustedWebContent } from './webHtml'
import { pinnedHttpRequest, type PinnedHttpResponse } from './webHttp'
import { isAllowedSearxngIp, type ResolvedWebSearchConfig } from './webSearchStore'

const DEFAULT_MAX_RESULTS = 5
const MAX_ALLOWED_RESULTS = 10

export interface WebSearchResultItem {
  title: string
  url: string
  snippet: string
}

export interface WebSearchOptions {
  maxResults?: number
  signal?: AbortSignal
  timeoutMs?: number
  lookupFn?: HostLookupFn
  env?: NodeJS.ProcessEnv
  /** Optional single-hop transport seam for deterministic unit tests (never follows redirects). */
  requestOnce?: (req: {
    method: 'GET' | 'POST'
    url: URL
    headers: Record<string, string>
    body?: string
    signal?: AbortSignal
  }) => Promise<PinnedHttpResponse>
}

export async function resolveAndValidateSearxngHost(
  host: string,
  lookupFn?: HostLookupFn
): Promise<LookupAddress[]> {
  if (isAllowedSearxngIp(host)) {
    const family = host.includes(':') ? 6 : 4
    return [{ address: host, family }]
  }
  const resolved = lookupFn
    ? [...(await lookupFn(host))]
    : await dns.promises.lookup(host, { all: true, verbatim: true })
  if (resolved.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${host}`)
  }
  for (const entry of resolved) {
    if (!isAllowedSearxngIp(entry.address)) {
      throw new EgressSsrfError(
        host,
        entry.address,
        `SearXNG host resolved to disallowed IP ${entry.address}`
      )
    }
  }
  return resolved
}

function scrubSecret(message: string, apiKey: string | null): string {
  const withoutKey = apiKey ? message.split(apiKey).join('[redacted]') : message
  return stripControlAndAnsi(redact(withoutKey))
}

function buildProviderRequest(
  config: ResolvedWebSearchConfig,
  query: string,
  count: number
): { method: 'GET' | 'POST'; url: URL; headers: Record<string, string>; body?: string } {
  switch (config.provider) {
    case 'brave': {
      const url = new URL('https://api.search.brave.com/res/v1/web/search')
      url.searchParams.set('q', query)
      url.searchParams.set('count', String(count))
      return {
        method: 'GET',
        url,
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': config.apiKey ?? '',
        },
      }
    }
    case 'tavily':
      return {
        method: 'POST',
        url: new URL('https://api.tavily.com/search'),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          api_key: config.apiKey ?? '',
          query,
          max_results: count,
        }),
      }
    case 'exa':
      return {
        method: 'POST',
        url: new URL('https://api.exa.ai/search'),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-api-key': config.apiKey ?? '',
        },
        body: JSON.stringify({
          query,
          numResults: count,
          contents: { text: { maxCharacters: 500 } },
        }),
      }
    case 'searxng': {
      const base = config.searxngUrl ?? ''
      const url = new URL(`${base.replace(/\/+$/, '')}/search`)
      url.searchParams.set('format', 'json')
      url.searchParams.set('q', query)
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`
      return { method: 'GET', url, headers }
    }
    default: {
      const exhaustive: never = config.provider
      throw new Error(`Unsupported search provider: ${String(exhaustive)}`)
    }
  }
}

const searchResultItemSchema = z.object({
  title: z.string().nullish(),
  url: z.string().nullish(),
  description: z.string().nullish(),
  content: z.string().nullish(),
  text: z.string().nullish(),
})

const braveResponseSchema = z.union([
  z.object({
    type: z.literal('search').optional(),
    web: z.object({ results: z.array(searchResultItemSchema) }),
  }),
  z.object({
    type: z.literal('search'),
    web: z.undefined().optional(),
  }),
])

const standardResultsResponseSchema = z.object({
  results: z.array(searchResultItemSchema),
})

type RawSearchResultItem = z.infer<typeof searchResultItemSchema>

function parseProviderResults(
  provider: ResolvedWebSearchConfig['provider'],
  payload: unknown,
  count: number
): WebSearchResultItem[] {
  let rawItems: RawSearchResultItem[]
  switch (provider) {
    case 'brave': {
      const parsed = braveResponseSchema.safeParse(payload)
      if (!parsed.success) {
        throw new Error(`Web search (${provider}) returned unexpected response format.`)
      }
      rawItems = parsed.data.web?.results ?? []
      break
    }
    case 'tavily':
    case 'exa':
    case 'searxng': {
      const parsed = standardResultsResponseSchema.safeParse(payload)
      if (!parsed.success) {
        throw new Error(`Web search (${provider}) returned unexpected response format.`)
      }
      rawItems = parsed.data.results
      break
    }
    default: {
      const exhaustive: never = provider
      throw new Error(`Unsupported search provider: ${String(exhaustive)}`)
    }
  }
  const items: WebSearchResultItem[] = []
  for (const raw of rawItems) {
    if (items.length >= count) break
    const title = (raw.title ?? '').trim()
    const url = (raw.url ?? '').trim()
    const snippet =
      (raw.description ?? '').trim() || (raw.content ?? '').trim() || (raw.text ?? '').trim()
    if (!url && !title) continue
    items.push({
      title: stripControlAndAnsi(title || url),
      url: stripControlAndAnsi(url),
      snippet: stripControlAndAnsi(snippet).replace(/\s+/g, ' ').slice(0, 500),
    })
  }
  return items
}

export async function runWebSearch(
  config: ResolvedWebSearchConfig,
  query: string,
  options: WebSearchOptions = {}
): Promise<string> {
  const trimmedQuery = query.trim()
  if (!trimmedQuery) throw new Error('Search query must not be empty.')
  const count = Math.max(
    1,
    Math.min(options.maxResults ?? DEFAULT_MAX_RESULTS, MAX_ALLOWED_RESULTS)
  )
  const req = buildProviderRequest(config, trimmedQuery, count)
  const resolveHost =
    config.provider === 'searxng'
      ? (host: string) => resolveAndValidateSearxngHost(host, options.lookupFn)
      : (host: string) => resolveAndValidatePublicHost(host, options.lookupFn)

  let response: PinnedHttpResponse
  try {
    response = options.requestOnce
      ? await options.requestOnce({ ...req, signal: options.signal })
      : await pinnedHttpRequest({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: req.body,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
          resolveHost,
          env: options.env,
        })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Web search (${config.provider}) failed: ${scrubSecret(detail, config.apiKey)}`)
  }

  // Never follow redirects on authenticated search requests (prevents API key leakage).
  if (response.status >= 300 && response.status < 400) {
    throw new Error(
      `Web search (${config.provider}) returned unexpected redirect (HTTP ${response.status}).`
    )
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Web search (${config.provider}) returned HTTP ${response.status}.`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(response.body.toString('utf8'))
  } catch {
    throw new Error(`Web search (${config.provider}) returned invalid JSON.`)
  }

  const results = parseProviderResults(config.provider, parsed, count)
  const body =
    results.length === 0
      ? 'No results found.'
      : results
          .map((item, idx) =>
            [`${idx + 1}. ${item.title}`, item.url, item.snippet].filter(Boolean).join('\n')
          )
          .join('\n\n')
  return wrapUntrustedWebContent(
    { url: `${config.provider}://${config.host}`, contentType: 'application/json' },
    body
  )
}
