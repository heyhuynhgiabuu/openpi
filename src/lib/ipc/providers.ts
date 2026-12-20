import { z } from 'zod'

// ─── Provider info ───────────────────────────────────────────────────────────

export const providerInfoSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  configured: z.boolean(),
  modelCount: z.number(),
  source: z.string().optional(),
  credentialType: z.enum(['api_key', 'oauth', 'env', 'other']).optional(),
  authMethods: z.array(z.enum(['api_key', 'oauth'])).default([]),
  /** Set when a credential is still stored under this provider's renamed (legacy) id. */
  legacyCredentialId: z.string().optional(),
})
export type ProviderInfo = z.infer<typeof providerInfoSchema>

// OAuth login event streamed from main → renderer during login flow
const providerWebUrlSchema = z.string().refine((value) => {
  if (!URL.canParse(value)) return false
  return ['http:', 'https:'].includes(new URL(value).protocol)
})

export const providerLoginEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    url: providerWebUrlSchema,
    instructions: z.string().optional(),
  }),
  z.object({ type: z.literal('progress'), message: z.string() }),
  z.object({
    type: z.literal('prompt'),
    message: z.string(),
    placeholder: z.string().optional(),
    allowEmpty: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('select'),
    message: z.string(),
    options: z.array(z.object({ id: z.string(), label: z.string() })),
  }),
  z.object({
    type: z.literal('device_code'),
    verificationUri: providerWebUrlSchema,
    userCode: z.string(),
    intervalSeconds: z.number().optional(),
    expiresInSeconds: z.number().optional(),
  }),
  z.object({ type: z.literal('success') }),
  z.object({ type: z.literal('error'), message: z.string() }),
])
export type ProviderLoginEvent = z.infer<typeof providerLoginEventSchema>

export const setProviderKeySchema = z.object({
  provider: z.string().min(1),
  apiKey: z.string().min(1),
})
export type SetProviderKey = z.infer<typeof setProviderKeySchema>

export const removeProviderKeySchema = z.object({
  provider: z.string().min(1),
})
export type RemoveProviderKey = z.infer<typeof removeProviderKeySchema>

export const loginProviderSchema = z.object({
  providerId: z.string().min(1),
})
export type LoginProvider = z.infer<typeof loginProviderSchema>

export const cancelProviderLoginSchema = z
  .object({ providerId: z.string().min(1).optional() })
  .optional()
  .default({})
export type CancelProviderLogin = z.infer<typeof cancelProviderLoginSchema>

export const logoutProviderSchema = z.object({
  providerId: z.string().min(1),
})
export type LogoutProvider = z.infer<typeof logoutProviderSchema>

export const resolveProviderPromptSchema = z.object({
  providerId: z.string().min(1),
  value: z.string(),
})
export type ResolveProviderPrompt = z.infer<typeof resolveProviderPromptSchema>

// ─── Custom provider ─────────────────────────────────────────────────────────

/** Valid provider ID: lowercase letters, numbers, hyphens, underscores; must start with letter/digit */
export const CUSTOM_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]*$/

export const customProviderModelSchema = z.object({
  /** Model identifier sent to the API */
  id: z.string().min(1, 'Model ID is required'),
  /** Human-readable display name (falls back to id when omitted) */
  name: z.string().optional(),
})
export type CustomProviderModel = z.infer<typeof customProviderModelSchema>

export const customProviderSchema = z.object({
  /** Provider identifier — written as the key in models.json */
  id: z
    .string()
    .regex(CUSTOM_PROVIDER_ID_RE, 'Lowercase letters, numbers, hyphens, or underscores'),
  /** Optional human-readable name shown in model selector */
  name: z.string().optional(),
  /** OpenAI-compatible base URL (e.g. https://api.myprovider.com/v1) */
  baseUrl: z.string().url('Must be a valid URL'),
  /** API key — stored in models.json; leave empty to rely on headers or env vars */
  apiKey: z.string().optional(),
  /** At least one model must be declared */
  models: z.array(customProviderModelSchema).min(1, 'Add at least one model'),
  /** Optional extra request headers (key → value) */
  headers: z.record(z.string(), z.string()).optional(),
})
export type CustomProvider = z.infer<typeof customProviderSchema>

export const removeCustomProviderSchema = z.object({
  id: z.string().min(1),
})
export type RemoveCustomProvider = z.infer<typeof removeCustomProviderSchema>

/** Summary of a custom provider as stored in models.json */
export const customProviderInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  baseUrl: z.string(),
  modelCount: z.number(),
  hasApiKey: z.boolean(),
})
export type CustomProviderInfo = z.infer<typeof customProviderInfoSchema>

// ─── Model info ─────────────────────────────────────────────────────────────

export const modelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  reasoning: z.boolean(),
  contextWindow: z.number(),
  thinkingLevels: z.array(z.string()).optional(),
})
export type ModelInfo = z.infer<typeof modelInfoSchema>

// ─── auth.json import ────────────────────────────────────────────────────────

export const authImportCandidateSchema = z.object({
  providerId: z.string(),
  type: z.enum(['api_key', 'oauth', 'unknown']),
  status: z.enum(['importable', 'already_stored', 'invalid']),
  rotatingOAuth: z.boolean(),
})
export type AuthImportCandidate = z.infer<typeof authImportCandidateSchema>

export const authImportPreviewSchema = z.object({
  exists: z.boolean(),
  candidates: z.array(authImportCandidateSchema),
  warnings: z.array(z.string()),
})
export type AuthImportPreview = z.infer<typeof authImportPreviewSchema>

export const importAuthJsonSchema = z
  .object({
    overwrite: z.boolean().optional(),
  })
  .optional()
  .default({})
export type ImportAuthJson = z.infer<typeof importAuthJsonSchema>

export const authImportResultSchema = z.object({
  imported: z.array(z.string()),
  skipped: z.array(z.string()),
  warnings: z.array(z.string()),
})
export type AuthImportResult = z.infer<typeof authImportResultSchema>
