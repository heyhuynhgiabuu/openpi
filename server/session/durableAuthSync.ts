import path from 'node:path'
import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Api,
  type CredentialStore,
  type Model,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import { z } from 'zod'
import type { ModelInfo } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import {
  type AuthImportResult,
  executeAuthJsonImport,
  previewAuthJsonImport,
  ROTATING_OAUTH_WARNING,
} from '../services/credentials/authImport'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { migrateAuthJsonOnce } from './durableMigration'
import type { SessionIndexStore } from './sessionIndex'

const thinkingLevelSchema = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export function parseThinkingLevel(value: string | undefined): ModelThinkingLevel | undefined {
  const parsed = thinkingLevelSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export function resolveModelThinkingLevel(
  model: Model<Api>,
  settings: {
    getDefaultThinkingLevel(): string | undefined
    getModelThinkingLevels(): Record<string, string>
  },
  override?: string
): ModelThinkingLevel {
  const modelKey = `${model.provider}/${model.id}`
  const candidate =
    parseThinkingLevel(override) ??
    parseThinkingLevel(settings.getModelThinkingLevels()[modelKey]) ??
    parseThinkingLevel(settings.getDefaultThinkingLevel())
  return candidate ? clampThinkingLevel(model, candidate) : 'off'
}

export async function resolveDefaultSessionDefaults(options: {
  runtime: OpenPiModelsRuntime
  agentDir: string
  cwd?: string | null
  projectTrusted?: boolean
}): Promise<{ model: ModelInfo | null; thinkingLevel: ModelThinkingLevel | null }> {
  const remote = options.cwd ? isRemoteWorkspaceKey(options.cwd) : false
  const settings = createOpenPiSettingsStore({
    agentDir: options.agentDir,
    cwd: remote ? undefined : (options.cwd ?? undefined),
    projectTrusted: remote ? false : (options.projectTrusted ?? false),
  })
  const chosen = await options.runtime.chooseModel(settings)
  if (!chosen) return { model: null, thinkingLevel: null }
  const resolved = options.runtime.models.getModel(chosen.provider, chosen.modelId)
  if (!resolved) return { model: null, thinkingLevel: null }
  return {
    model: {
      id: resolved.id,
      name: resolved.name,
      provider: resolved.provider,
      reasoning: resolved.reasoning ?? false,
      contextWindow: resolved.contextWindow ?? 0,
      thinkingLevels: getSupportedThinkingLevels(resolved),
    },
    thinkingLevel: resolveModelThinkingLevel(resolved, settings),
  }
}

export async function resolveInitialModelChoice(
  runtime: OpenPiModelsRuntime,
  settings: { getDefaultProvider(): string | undefined; getDefaultModel(): string | undefined },
  initialModel?: { provider: string; modelId: string }
): Promise<{ provider: string; modelId: string }> {
  if (
    initialModel &&
    runtime.models.getModel(initialModel.provider, initialModel.modelId) &&
    (await runtime.models.checkAuth(initialModel.provider))
  ) {
    return initialModel
  }
  const choice = await runtime.chooseModel(settings)
  if (!choice) throw new Error('no model has credentials; sign in to one in settings')
  return choice
}

/** Model and thinking level for a new or imported conversation; throws when nothing is signed in. */
export async function resolveNewConversationModel(
  runtime: OpenPiModelsRuntime,
  settings: ReturnType<typeof createOpenPiSettingsStore>,
  initialModel?: { provider: string; modelId: string },
  initialThinkingLevel?: string
): Promise<{
  modelRef: { provider: string; modelId: string }
  thinkingLevel: ModelThinkingLevel | undefined
}> {
  const choice = await resolveInitialModelChoice(runtime, settings, initialModel)
  const resolved = runtime.models.getModel(choice.provider, choice.modelId)
  const thinkingLevel = resolved
    ? resolveModelThinkingLevel(resolved, settings, initialThinkingLevel)
    : parseThinkingLevel(initialThinkingLevel ?? settings.getDefaultThinkingLevel())
  return { modelRef: { provider: choice.provider, modelId: choice.modelId }, thinkingLevel }
}

export const AUTH_DISCONNECTED_PREF_KEY = 'durable.auth_disconnected_providers'

const disconnectedProvidersSchema = z.array(z.string())

export function readDisconnectedProviders(sessionIndex: SessionIndexStore): Set<string> {
  const raw = sessionIndex.getPref(AUTH_DISCONNECTED_PREF_KEY)
  if (!raw) return new Set()
  try {
    const parsed = disconnectedProvidersSchema.safeParse(JSON.parse(raw))
    return parsed.success ? new Set(parsed.data) : new Set()
  } catch {
    return new Set()
  }
}

export async function markProviderDisconnected(
  sessionIndex: SessionIndexStore,
  providerId: string
): Promise<void> {
  const set = readDisconnectedProviders(sessionIndex)
  if (set.has(providerId)) return
  set.add(providerId)
  await sessionIndex.setPref(AUTH_DISCONNECTED_PREF_KEY, JSON.stringify([...set].sort()))
}

export async function unmarkProviderDisconnected(
  sessionIndex: SessionIndexStore,
  providerId: string
): Promise<void> {
  const set = readDisconnectedProviders(sessionIndex)
  if (!set.delete(providerId)) return
  await sessionIndex.setPref(AUTH_DISCONNECTED_PREF_KEY, JSON.stringify([...set].sort()))
}

/**
 * Syncs newly added non-rotating `api_key` credentials from `~/.pi/agent/auth.json` into
 * `SafeStorageCredentialStore` without overwriting stored entries, touching rotating OAuth tokens,
 * or re-importing deliberately disconnected providers.
 */
export async function syncMissingApiKeysFromAuthJson(options: {
  agentDir: string
  credentialStore: CredentialStore
  safeStorageAvailable: boolean
  excludedProviderIds?: ReadonlySet<string>
  emitWarning?: (message: string) => void
}): Promise<AuthImportResult> {
  const { agentDir, credentialStore, safeStorageAvailable, excludedProviderIds, emitWarning } =
    options
  if (!safeStorageAvailable) return { imported: [], skipped: [], warnings: [] }

  const authPath = path.join(agentDir, 'auth.json')
  const preview = await previewAuthJsonImport({ authPath, store: credentialStore })
  if (!preview.exists) return { imported: [], skipped: [], warnings: [] }

  const missingApiKeyIds = preview.candidates
    .filter(
      (candidate) =>
        candidate.status === 'importable' &&
        candidate.type === 'api_key' &&
        !excludedProviderIds?.has(candidate.providerId)
    )
    .map((candidate) => candidate.providerId)

  if (missingApiKeyIds.length === 0) {
    return { imported: [], skipped: [], warnings: [] }
  }

  const result = await executeAuthJsonImport({
    authPath,
    store: credentialStore,
    overwrite: false,
    providerIds: missingApiKeyIds,
  })
  for (const warning of result.warnings) {
    if (warning !== ROTATING_OAUTH_WARNING) emitWarning?.(warning)
  }
  return result
}

/** Runs the one-time full auth.json migration followed by ongoing missing-API-key sync. */
export async function runStartupAuthSync(options: {
  agentDir: string
  sessionIndex: SessionIndexStore
  credentialStore: CredentialStore
  safeStorageAvailable: boolean
  emitWarning?: (message: string) => void
}): Promise<void> {
  try {
    await migrateAuthJsonOnce(options)
    await syncMissingApiKeysFromAuthJson({
      agentDir: options.agentDir,
      credentialStore: options.credentialStore,
      safeStorageAvailable: options.safeStorageAvailable,
      excludedProviderIds: readDisconnectedProviders(options.sessionIndex),
      emitWarning: options.emitWarning,
    })
  } catch (error) {
    options.emitWarning?.(
      `startup auth sync failed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
