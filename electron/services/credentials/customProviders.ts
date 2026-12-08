import { existsSync, readFileSync } from 'node:fs'
import {
  createProvider,
  type Api,
  type AuthContext,
  type Model,
  type Provider,
  type ProviderHeaders,
  type ProviderStreams,
} from '@earendil-works/pi-ai'
import { z } from 'zod'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { lazyChatApiFor, SUPPORTED_CHAT_APIS } from './lazyApis'

/**
 * Zod-validated `~/.pi/agent/models.json` loader building `@earendil-works/pi-ai` `Provider`s.
 * Security rule: `!command` shell execution is disabled; only literals and `$ENV_VAR` refs are allowed.
 */

const SHELL_COMMAND_WARNING =
  'Shell !command credential resolution is disabled in OpenPi; use $ENV_VAR or store the key in safeStorage'

const supportedApiSchema = z.enum(SUPPORTED_CHAT_APIS)

const customModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  api: supportedApiSchema.optional(),
  reasoning: z.boolean().optional(),
  input: z.array(z.enum(['text', 'image'])).optional(),
  cost: z
    .object({
      input: z.number(),
      output: z.number(),
      cacheRead: z.number().optional(),
      cacheWrite: z.number().optional(),
    })
    .optional(),
  contextWindow: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  headers: z.record(z.string(), z.string()).optional(),
})

const customProviderConfigSchema = z.object({
  name: z.string().min(1).optional(),
  baseUrl: z.string().min(1),
  api: supportedApiSchema.optional(),
  apiKey: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  authHeader: z.boolean().optional(),
  models: z.array(customModelSchema).min(1),
})

const modelsJsonSchema = z.object({
  providers: z.record(z.string(), z.unknown()),
})

type CustomProviderConfig = z.infer<typeof customProviderConfigSchema>
type HeaderMap = Record<string, string>

function isShellCommandRef(value: string): boolean {
  return value.trim().startsWith('!')
}

const ENV_REF_PATTERN = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/

async function resolveValueRef(
  raw: string,
  ctx: AuthContext
): Promise<{ value: string | undefined; envName?: string }> {
  const trimmed = raw.trim()
  const match = ENV_REF_PATTERN.exec(trimmed)
  if (!match) return { value: trimmed.length > 0 ? trimmed : undefined }
  const envName = match[1] ?? match[2]
  if (!envName) return { value: undefined }
  const resolved = await ctx.env(envName)
  return { value: resolved && resolved.length > 0 ? resolved : undefined, envName }
}

function sanitizeHeaders(
  providerId: string,
  headers: HeaderMap | undefined,
  diagnostics: CustomizationDiagnostic[],
  modelsJsonPath: string,
  allowEnvRefs: boolean
): HeaderMap {
  const safe: HeaderMap = {}
  if (!headers) return safe
  for (const [key, value] of Object.entries(headers)) {
    if (isShellCommandRef(value)) {
      diagnostics.push({
        type: 'warning',
        message: `[models.json] provider "${providerId}" header "${key}": ${SHELL_COMMAND_WARNING}`,
        path: modelsJsonPath,
      })
      continue
    }
    if (!allowEnvRefs && ENV_REF_PATTERN.test(value.trim())) {
      diagnostics.push({
        type: 'warning',
        message: `[models.json] provider "${providerId}" model header "${key}": $ENV_VAR expansion is only supported in provider.headers`,
        path: modelsJsonPath,
      })
      continue
    }
    safe[key] = value
  }
  return safe
}

async function resolveHeaderMap(
  rawHeaders: Record<string, string>,
  ctx: AuthContext
): Promise<ProviderHeaders | undefined> {
  const entries = Object.entries(rawHeaders)
  if (entries.length === 0) return undefined
  const resolved: Record<string, string> = {}
  for (const [key, value] of entries) {
    const out = await resolveValueRef(value, ctx)
    if (out.value !== undefined) resolved[key] = out.value
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined
}

function buildCustomProvider(
  providerId: string,
  config: CustomProviderConfig,
  diagnostics: CustomizationDiagnostic[],
  modelsJsonPath: string
): Provider | undefined {
  let apiKeySpec = config.apiKey
  const rejectedApiKey = apiKeySpec !== undefined && isShellCommandRef(apiKeySpec)
  if (rejectedApiKey) {
    diagnostics.push({
      type: 'warning',
      message: `[models.json] provider "${providerId}" apiKey: ${SHELL_COMMAND_WARNING}`,
      path: modelsJsonPath,
    })
    apiKeySpec = undefined
  }
  const safeProviderHeaders = sanitizeHeaders(
    providerId,
    config.headers,
    diagnostics,
    modelsJsonPath,
    true
  )

  const apiMap: Partial<Record<Api, ProviderStreams>> = {}
  const models: Model<Api>[] = []
  for (const entry of config.models) {
    const api = entry.api ?? config.api
    if (!api) {
      diagnostics.push({
        type: 'warning',
        message: `[models.json] provider "${providerId}" model "${entry.id}" skipped: missing "api"`,
        path: modelsJsonPath,
      })
      continue
    }
    if (!apiMap[api]) apiMap[api] = lazyChatApiFor(api)
    const modelHeaders = sanitizeHeaders(
      providerId,
      entry.headers,
      diagnostics,
      modelsJsonPath,
      false
    )
    const model: Model<Api> = {
      id: entry.id,
      name: entry.name ?? entry.id,
      api,
      provider: providerId,
      baseUrl: config.baseUrl,
      reasoning: entry.reasoning ?? false,
      input: entry.input ?? ['text'],
      cost: {
        input: entry.cost?.input ?? 0,
        output: entry.cost?.output ?? 0,
        cacheRead: entry.cost?.cacheRead ?? 0,
        cacheWrite: entry.cost?.cacheWrite ?? 0,
      },
      contextWindow: entry.contextWindow ?? 128_000,
      maxTokens: entry.maxTokens ?? 16_384,
    }
    if (Object.keys(modelHeaders).length > 0) model.headers = modelHeaders
    models.push(model)
  }

  if (models.length === 0) return undefined
  const keyless = config.authHeader === false && apiKeySpec === undefined && !rejectedApiKey
  const headerOnlyAllowed = apiKeySpec === undefined && !rejectedApiKey
  return createProvider({
    id: providerId,
    name: config.name ?? providerId,
    baseUrl: config.baseUrl,
    models,
    api: apiMap,
    auth: {
      apiKey: {
        name: `${config.name ?? providerId} API key`,
        login: async (interaction) => {
          const key = await interaction.prompt({
            type: 'secret',
            message: `Enter API key for ${config.name ?? providerId}`,
          })
          return { type: 'api_key', key: key.trim() }
        },
        resolve: async ({ ctx, credential }) => {
          const baseHeaders = await resolveHeaderMap(safeProviderHeaders, ctx)
          const withAuthHeader = (apiKey: string): ProviderHeaders | undefined =>
            config.authHeader === true
              ? { Authorization: `Bearer ${apiKey}`, ...baseHeaders }
              : baseHeaders
          if (credential?.key) {
            return {
              auth: { apiKey: credential.key, headers: withAuthHeader(credential.key) },
              source: 'safeStorage',
            }
          }
          if (apiKeySpec !== undefined) {
            const resolved = await resolveValueRef(apiKeySpec, ctx)
            if (resolved.value) {
              return {
                auth: { apiKey: resolved.value, headers: withAuthHeader(resolved.value) },
                source: resolved.envName ?? 'models.json',
              }
            }
          }
          if (keyless || (headerOnlyAllowed && baseHeaders !== undefined)) {
            return { auth: { headers: baseHeaders }, source: 'models.json' }
          }
          return undefined
        },
      },
    },
  })
}

export interface LoadedCustomProviders {
  providers: Provider[]
  diagnostics: CustomizationDiagnostic[]
}

/** Load and validate custom providers from `~/.pi/agent/models.json` without executing shell commands. */
export function loadCustomProviders(modelsJsonPath: string): LoadedCustomProviders {
  const diagnostics: CustomizationDiagnostic[] = []
  if (!existsSync(modelsJsonPath)) return { providers: [], diagnostics }

  let rawText: string
  try {
    rawText = readFileSync(modelsJsonPath, 'utf-8')
  } catch {
    diagnostics.push({
      type: 'warning',
      message: `Failed to read models.json`,
      path: modelsJsonPath,
    })
    return { providers: [], diagnostics }
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch {
    // Never interpolate JSON.parse SyntaxError.message: models.json may contain literal API keys.
    diagnostics.push({
      type: 'warning',
      message: 'Failed to parse models.json: file is not valid JSON',
      path: modelsJsonPath,
    })
    return { providers: [], diagnostics }
  }

  const root = modelsJsonSchema.safeParse(parsedJson)
  if (!root.success) {
    diagnostics.push({
      type: 'warning',
      message: 'Invalid models.json: expected a top-level "providers" object',
      path: modelsJsonPath,
    })
    return { providers: [], diagnostics }
  }

  const providers: Provider[] = []
  for (const [providerId, rawConfig] of Object.entries(root.data.providers)) {
    const parsedConfig = customProviderConfigSchema.safeParse(rawConfig)
    if (!parsedConfig.success) {
      diagnostics.push({
        type: 'warning',
        message: `[models.json] skipped invalid provider "${providerId}"`,
        path: modelsJsonPath,
      })
      continue
    }
    const built = buildCustomProvider(providerId, parsedConfig.data, diagnostics, modelsJsonPath)
    if (built) providers.push(built)
  }

  return { providers, diagnostics }
}
