import { z } from 'zod'

/**
 * Shared Zod contracts for first-party `openpi.web` (`web_fetch` + BYOK `web_search`).
 * Desktop-only IPC — never exposed on `electron/remote/allowlist.ts` and never
 * carries plaintext API keys back to the renderer.
 */

export const webSearchProviderSchema = z.enum(['none', 'brave', 'tavily', 'exa', 'searxng'])
export type WebSearchProvider = z.infer<typeof webSearchProviderSchema>

export const webSearchStatusSchema = z.object({
  provider: webSearchProviderSchema,
  configured: z.boolean(),
  hasApiKey: z.boolean(),
  searxngUrl: z.string().nullable(),
  cipherAvailable: z.boolean(),
  error: z.string().optional(),
})
export type WebSearchStatus = z.infer<typeof webSearchStatusSchema>

export const webToolsStatusSchema = z.object({
  fetchEnabled: z.boolean(),
  search: webSearchStatusSchema,
})
export type WebToolsStatus = z.infer<typeof webToolsStatusSchema>

export const saveWebSearchConfigRequestSchema = z.object({
  provider: webSearchProviderSchema,
  apiKey: z.string().max(4096).optional(),
  keepExistingKey: z.boolean().optional(),
  searxngUrl: z.string().max(2048).optional(),
})
export type SaveWebSearchConfigRequest = z.infer<typeof saveWebSearchConfigRequestSchema>

export const webToolsMutationResultSchema = z.object({
  ok: z.boolean(),
  status: webToolsStatusSchema.optional(),
  error: z.string().optional(),
})
export type WebToolsMutationResult = z.infer<typeof webToolsMutationResultSchema>

export const WEB_SEARCH_PROVIDER_PREF_KEY = 'web.search.provider'
export const WEB_SEARCH_SEARXNG_URL_PREF_KEY = 'web.search.searxng_url'

export interface WebSearchProviderMeta {
  readonly id: WebSearchProvider
  readonly label: string
  readonly host: string | null
  readonly requiresApiKey: boolean
  readonly docsUrl: string | null
}

export const WEB_SEARCH_PROVIDERS: readonly WebSearchProviderMeta[] = [
  { id: 'none', label: 'Disabled', host: null, requiresApiKey: false, docsUrl: null },
  {
    id: 'brave',
    label: 'Brave Search',
    host: 'api.search.brave.com',
    requiresApiKey: true,
    docsUrl: 'https://brave.com/search/api/',
  },
  {
    id: 'tavily',
    label: 'Tavily',
    host: 'api.tavily.com',
    requiresApiKey: true,
    docsUrl: 'https://tavily.com/',
  },
  {
    id: 'exa',
    label: 'Exa',
    host: 'api.exa.ai',
    requiresApiKey: true,
    docsUrl: 'https://exa.ai/',
  },
  {
    id: 'searxng',
    label: 'SearXNG (self-hosted)',
    host: null,
    requiresApiKey: false,
    docsUrl: 'https://docs.searxng.org/',
  },
] as const

export function parseWebSearchProvider(raw: string | null | undefined): WebSearchProvider {
  const parsed = webSearchProviderSchema.safeParse(raw)
  return parsed.success ? parsed.data : 'none'
}
