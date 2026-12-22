import {
  type Api,
  type AuthContext,
  type AuthInteraction,
  type CredentialStore,
  type Model,
  type ModelsStore,
  type MutableModels,
  type Provider,
} from '@earendil-works/pi-ai'
import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import { loadCustomProviders } from './customProviders'

/**
 * Direct `@earendil-works/pi-ai` model runtime for OpenPi (Stage 2).
 * Combines `builtinModels()` + `SafeStorageCredentialStore` + `SqliteModelsStore` +
 * Zod `models.json` custom provider overlay with zero `@earendil-works/pi-coding-agent` imports.
 */

export interface OpenPiProviderStatus {
  id: string
  displayName: string
  configured: boolean
  modelCount: number
  source?: string
  credentialType?: 'api_key' | 'oauth' | 'env' | 'other'
  authMethods: Array<'api_key' | 'oauth'>
}

export interface OpenPiModelChoice {
  provider: string
  modelId: string
  fallback: boolean
}

export interface OpenPiModelsRuntimeOptions {
  credentials: CredentialStore
  modelsStore?: ModelsStore
  authContext?: AuthContext
  modelsJsonPath?: string
  onDiagnostic?: (diagnostic: CustomizationDiagnostic) => void
}

export interface OpenPiModelsRuntime {
  readonly models: MutableModels
  reloadCustomProviders(): CustomizationDiagnostic[]
  getProviderStatuses(): Promise<OpenPiProviderStatus[]>
  getAvailableModels(): Promise<readonly Model<Api>[]>
  setApiKey(providerId: string, apiKey: string): Promise<void>
  loginOAuth(providerId: string, interaction: AuthInteraction): Promise<void>
  logout(providerId: string): Promise<void>
  chooseModel(settings: {
    getDefaultProvider(): string | undefined
    getDefaultModel(): string | undefined
  }): Promise<OpenPiModelChoice | undefined>
}

export function createOpenPiModels(options: OpenPiModelsRuntimeOptions): OpenPiModelsRuntime {
  const models = builtinModels({
    credentials: options.credentials,
    modelsStore: options.modelsStore,
    authContext: options.authContext,
  })
  // Snapshot built-in providers so custom overlays that replace a built-in can restore it on reload.
  const builtinsById = new Map<string, Provider>(
    models.getProviders().map((provider) => [provider.id, provider])
  )
  const customIds = new Set<string>()

  function reloadCustomProviders(): CustomizationDiagnostic[] {
    for (const id of customIds) {
      const builtin = builtinsById.get(id)
      if (builtin) {
        models.setProvider(builtin)
      } else {
        models.deleteProvider(id)
      }
    }
    customIds.clear()
    if (!options.modelsJsonPath) return []
    const loaded = loadCustomProviders(options.modelsJsonPath)
    for (const diagnostic of loaded.diagnostics) options.onDiagnostic?.(diagnostic)
    for (const provider of loaded.providers) {
      models.setProvider(provider)
      customIds.add(provider.id)
    }
    return loaded.diagnostics
  }

  reloadCustomProviders()

  return {
    models,
    reloadCustomProviders,

    async getProviderStatuses(): Promise<OpenPiProviderStatus[]> {
      const stored = await options.credentials.list()
      const storedTypes = new Map(stored.map((info) => [info.providerId, info.type]))
      const modelCounts = new Map<string, number>()
      for (const model of models.getModels()) {
        modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1)
      }
      const providers = models.getProviders()
      const checks = await Promise.all(
        providers.map(async (provider) => {
          const check = await models.checkAuth(provider.id)
          const storedType = storedTypes.get(provider.id)
          const configured = check !== undefined
          let credentialType: OpenPiProviderStatus['credentialType']
          if (configured) {
            if (storedType) {
              credentialType = storedType
            } else {
              credentialType =
                check.source && /^[A-Z_][A-Z0-9_]*$/.test(check.source) ? 'env' : 'other'
            }
          }
          const authMethods: Array<'api_key' | 'oauth'> = []
          if (provider.auth.apiKey?.login) authMethods.push('api_key')
          if (provider.auth.oauth) authMethods.push('oauth')
          const status: OpenPiProviderStatus = {
            id: provider.id,
            displayName: provider.name,
            configured,
            modelCount: modelCounts.get(provider.id) ?? 0,
            authMethods,
          }
          if (check?.source) status.source = check.source
          if (credentialType) status.credentialType = credentialType
          return status
        })
      )
      return checks
    },

    getAvailableModels(): Promise<readonly Model<Api>[]> {
      return models.getAvailable()
    },

    async setApiKey(providerId: string, apiKey: string): Promise<void> {
      const trimmed = apiKey.trim()
      if (!trimmed) throw new Error(`API key for "${providerId}" cannot be empty`)
      await options.credentials.modify(providerId, async () => ({
        type: 'api_key',
        key: trimmed,
      }))
    },

    async loginOAuth(providerId: string, interaction: AuthInteraction): Promise<void> {
      await models.login(providerId, 'oauth', interaction)
    },

    async logout(providerId: string): Promise<void> {
      await models.logout(providerId)
    },

    async chooseModel(settings): Promise<OpenPiModelChoice | undefined> {
      const provider = settings.getDefaultProvider()
      const modelId = settings.getDefaultModel()
      if (provider && modelId && models.getModel(provider, modelId)) {
        const auth = await models.checkAuth(provider)
        if (auth) return { provider, modelId, fallback: false }
      }
      const available = await models.getAvailable()
      const first = available[0]
      return first ? { provider: first.provider, modelId: first.id, fallback: true } : undefined
    },
  }
}
