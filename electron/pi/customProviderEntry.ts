import type { CustomProvider } from '../../src/lib/ipc'

/** One `models.json` provider entry as OpenPi writes it from the custom-provider form. */
export interface ModelsJsonProviderEntry {
  name?: string
  baseUrl?: string
  api?: string
  apiKey?: string
  /** `false` with no `apiKey` marks a keyless provider (see `services/credentials/customProviders.ts`). */
  authHeader?: boolean
  models?: Array<{ id: string; name?: string }>
  headers?: Record<string, string>
}

/**
 * Builds the `models.json` entry for a provider added from the form. The form says the API key is
 * optional, so a provider saved with neither a key nor headers (a local Ollama or LM Studio server)
 * is marked keyless; without the marker the loader never authenticates it and its models never
 * become available.
 */
export function customProviderEntry(provider: CustomProvider): ModelsJsonProviderEntry {
  const entry: ModelsJsonProviderEntry = {
    baseUrl: provider.baseUrl,
    api: 'openai-completions',
    models: provider.models.map((m) => (m.name ? { id: m.id, name: m.name } : { id: m.id })),
  }
  if (provider.name) entry.name = provider.name
  if (provider.apiKey) entry.apiKey = provider.apiKey
  const hasHeaders = provider.headers !== undefined && Object.keys(provider.headers).length > 0
  if (hasHeaders) entry.headers = provider.headers
  if (!provider.apiKey && !hasHeaders) entry.authHeader = false
  return entry
}
