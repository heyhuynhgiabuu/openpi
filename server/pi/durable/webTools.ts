import { defineExtension, defineTool, type ToolExecutionResult } from '@earendil-works/pi-durable'
import { int, obj, opt, str } from '@earendil-works/pi-schema'
import type { PermissionStore } from '../../services/permissionStore'
import { fetchWebUrl } from '../../services/webFetch'
import { runWebSearch } from '../../services/webSearch'
import type { WebSearchStore } from '../../services/webSearchStore'
import {
  assertWebSearchConfigAllowed,
  createApprovedSearchTargetTracker,
  type WebSearchTarget,
} from './policyWebEval'

/**
 * First-party `openpi.web` durable extension (docs/decisions/2026-12-20-web-tools.md):
 * - `web_fetch` is always registered (zero-config, SSRF-pinned, bounded HTML→Markdown).
 * - `web_search` is registered only when a BYOK search provider is configured.
 * Non-deferred (`callers: ['model']`, `replay: 'safe'`) per docs/decisions/2026-12-20-web-tools.md
 * so web lookup stays directly available without an extra discovery turn.
 */

export const WEB_TOOLS_EXTENSION = 'openpi.web'

export interface WebSearchCallOptions {
  maxResults?: number
  signal?: AbortSignal
  conversationId?: number
  callId?: string
}

export interface WebToolsWiring {
  isSearchConfigured: () => Promise<boolean> | boolean
  getSearchTarget?: () => WebSearchTarget | null
  onSearchApproved?: (conversationId: number, callId: string, target: WebSearchTarget) => void
  isSandboxNetworkEgressEnabled?: () => boolean
  fetchUrl?: (url: string, opts: { maxChars?: number; signal?: AbortSignal }) => Promise<string>
  searchWeb?: (query: string, opts: WebSearchCallOptions) => Promise<string>
}

export function createDurableWebToolsWiring(deps: {
  webSearchStore?: WebSearchStore
  permissionStore?: PermissionStore
  isSandboxNetworkEgressEnabled: () => boolean
  runSearch?: typeof runWebSearch
}): WebToolsWiring {
  const store = deps.webSearchStore
  if (!store) {
    return {
      isSearchConfigured: () => false,
      isSandboxNetworkEgressEnabled: deps.isSandboxNetworkEgressEnabled,
    }
  }
  const approvedTargets = createApprovedSearchTargetTracker()
  const run = deps.runSearch ?? runWebSearch
  return {
    isSearchConfigured: () => store.isConfigured(),
    getSearchTarget: () => store.getActiveProviderTarget(),
    isSandboxNetworkEgressEnabled: deps.isSandboxNetworkEgressEnabled,
    onSearchApproved: (convId, callId, target) => approvedTargets.record(convId, callId, target),
    searchWeb: async (query, opts) => {
      const approvedTarget =
        opts.conversationId !== undefined && opts.callId
          ? approvedTargets.consume(opts.conversationId, opts.callId)
          : undefined
      const cfg = await store.resolveActiveConfig()
      if (!cfg) throw new Error('No web search provider is configured.')
      assertWebSearchConfigAllowed(cfg, {
        permissionStore: deps.permissionStore,
        isSandboxNetworkEgressEnabled: deps.isSandboxNetworkEgressEnabled,
        approvedTarget,
      })
      return run(cfg, query, opts)
    },
  }
}

export async function defaultFetchUrl(
  url: string,
  opts: { maxChars?: number; signal?: AbortSignal }
): Promise<string> {
  const result = await fetchWebUrl(url, {
    maxChars: opts.maxChars,
    signal: opts.signal,
  })
  if (!result.ok) throw new Error(result.message)
  return result.text
}

function buildWebFetchTool(
  fetchUrl: (url: string, opts: { maxChars?: number; signal?: AbortSignal }) => Promise<string>
) {
  return defineTool({
    name: 'web_fetch',
    description:
      'Fetch an external http(s) URL (ports 80/443, public DNS host) as bounded Markdown/text. Cross-host redirects are returned without following.',
    callers: ['model'],
    replay: 'safe',
    parameters: obj({
      url: str({ description: 'Absolute http:// or https:// URL to fetch.' }),
      maxChars: opt(int({ description: 'Max characters to return (default 50000).' })),
    }),
    execute: async (params, _api, context) => {
      const text = await fetchUrl(params.url, {
        maxChars: params.maxChars,
        signal: context.abortSignal,
      })
      return {
        output: [{ type: 'text', text }],
        details: { url: params.url },
      } satisfies ToolExecutionResult<{ url: string }>
    },
  })
}

function buildWebSearchTool(
  searchWeb: (query: string, opts: WebSearchCallOptions) => Promise<string>
) {
  return defineTool({
    name: 'web_search',
    description:
      'Search the web using the configured BYOK search provider and return bounded titles, URLs, and snippets.',
    callers: ['model'],
    replay: 'safe',
    parameters: obj({
      query: str({ description: 'Search query string.' }),
      maxResults: opt(int({ description: 'Number of results (1-10, default 5).' })),
    }),
    execute: async (params, api, context) => {
      const text = await searchWeb(params.query, {
        maxResults: params.maxResults,
        signal: context.abortSignal,
        conversationId: Number(api.conversationId),
        callId: api.callId,
      })
      return {
        output: [{ type: 'text', text }],
        details: { query: params.query },
      } satisfies ToolExecutionResult<{ query: string }>
    },
  })
}

export function createWebToolsExtension(deps: {
  includeSearch: boolean
  fetchUrl: (url: string, opts: { maxChars?: number; signal?: AbortSignal }) => Promise<string>
  searchWeb?: (query: string, opts: WebSearchCallOptions) => Promise<string>
}) {
  const tools = [
    buildWebFetchTool(deps.fetchUrl),
    ...(deps.includeSearch && deps.searchWeb ? [buildWebSearchTool(deps.searchWeb)] : []),
  ]
  return defineExtension({ name: WEB_TOOLS_EXTENSION, tools })
}
