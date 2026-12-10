import fs from 'node:fs'
import path from 'node:path'
import { clampThinkingLevel } from '@earendil-works/pi-ai'
import type { IpcMain } from 'electron'
import type { AuthImportPreview, AuthImportResult, ModelInfo } from '../../src/lib/ipc'
import {
  authImportPreviewSchema,
  authImportResultSchema,
  type CustomProviderInfo,
  customProviderSchema,
  importAuthJsonSchema,
  IPC,
  loginProviderSchema,
  providerInfoSchema,
  logoutProviderSchema,
  type ProviderInfo,
  removeCustomProviderSchema,
  removeProviderKeySchema,
  resolveProviderPromptSchema,
  setModelSchema,
  setProviderKeySchema,
  setThinkingSchema,
} from '../../src/lib/ipc'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { getAgentDir } from '../services/shellEnv'
import { parseThinkingLevel } from '../session/durableAuthSync'
import {
  getDurableMainHost,
  getPendingModel,
  getPendingThinkingLevel,
  getSessionState,
  setPendingModel,
  setPendingThinkingLevel,
} from '../session/sessionHost'

type ModelsJsonProviderEntry = {
  name?: string
  baseUrl?: string
  api?: string
  apiKey?: string
  models?: Array<{ id: string; name?: string }>
  headers?: Record<string, string>
}

type ModelsJson = {
  providers?: Record<string, ModelsJsonProviderEntry>
}

function readModelsJson(agentDir: string): ModelsJson {
  const modelsPath = path.join(agentDir, 'models.json')
  try {
    return JSON.parse(fs.readFileSync(modelsPath, 'utf-8')) as ModelsJson
  } catch {
    return {}
  }
}

function writeModelsJson(agentDir: string, data: ModelsJson): void {
  const modelsPath = path.join(agentDir, 'models.json')
  fs.mkdirSync(agentDir, { recursive: true })
  fs.writeFileSync(modelsPath, JSON.stringify(data, null, 2), 'utf-8')
}

function requireDurableHost() {
  const host = getDurableMainHost()
  if (!host) throw new Error('Durable runtime host is not initialized')
  return host
}

export function registerProviderHandlers(ipcMain: IpcMain): void {
  ipcMain.handle(IPC.GET_MODELS, async (): Promise<ModelInfo[]> => {
    return requireDurableHost().providers.getModels()
  })

  ipcMain.handle(IPC.SET_MODEL, async (event, raw: unknown) => {
    const { provider, modelId } = setModelSchema.parse(raw)
    if (!getSessionState()) {
      setPendingModel({ provider, modelId })
      const settings = createOpenPiSettingsStore({ agentDir: getAgentDir() })
      settings.setDefaultModel(provider, modelId)
      const runtime = await getDurableMainHost()
        ?.getModelsRuntime()
        .catch(() => null)
      const resolved = runtime?.models.getModel(provider, modelId)
      if (resolved) {
        const modelKey = `${provider}/${modelId}`
        const candidate =
          parseThinkingLevel(settings.getModelThinkingLevels()[modelKey]) ??
          parseThinkingLevel(getPendingThinkingLevel() ?? undefined) ??
          parseThinkingLevel(settings.getDefaultThinkingLevel())
        const nextLevel = candidate ? clampThinkingLevel(resolved, candidate) : 'off'
        setPendingThinkingLevel(nextLevel)
        if (!event.sender.isDestroyed()) {
          event.sender.send(IPC.SESSION_EVENT, { type: 'thinking_changed', level: nextLevel })
        }
      }
      return
    }
    getDurableMainHost()?.sendCommand({ type: 'set_model', provider, modelId })
  })

  ipcMain.handle(IPC.SET_THINKING, async (_event, raw: unknown) => {
    const { level } = setThinkingSchema.parse(raw)
    if (!getSessionState()) {
      setPendingThinkingLevel(level)
      const pending = getPendingModel()
      const settings = createOpenPiSettingsStore({ agentDir: getAgentDir() })
      const provider = pending?.provider ?? settings.getDefaultProvider()
      const modelId = pending?.modelId ?? settings.getDefaultModel()
      const modelKey = provider && modelId ? `${provider}/${modelId}` : undefined
      settings.setDefaultThinkingLevel(level, modelKey)
      return
    }
    getDurableMainHost()?.sendCommand({ type: 'set_thinking', level })
  })

  ipcMain.handle(IPC.PREVIEW_AUTH_IMPORT, async (): Promise<AuthImportPreview> => {
    return authImportPreviewSchema.parse(await requireDurableHost().providers.previewAuthImport())
  })

  ipcMain.handle(IPC.IMPORT_AUTH_JSON, async (_event, raw: unknown): Promise<AuthImportResult> => {
    const { overwrite } = importAuthJsonSchema.parse(raw)
    return authImportResultSchema.parse(
      await requireDurableHost().providers.importAuthJson(overwrite)
    )
  })

  ipcMain.handle(IPC.GET_PROVIDERS, async (): Promise<ProviderInfo[]> => {
    return providerInfoSchema.array().parse(await requireDurableHost().providers.getProviders())
  })

  ipcMain.handle(IPC.SET_PROVIDER_KEY, async (_event, raw: unknown): Promise<void> => {
    const { provider, apiKey } = setProviderKeySchema.parse(raw)
    await requireDurableHost().providers.setProviderKey(provider, apiKey)
  })

  ipcMain.handle(IPC.REMOVE_PROVIDER_KEY, async (_event, raw: unknown): Promise<void> => {
    const { provider } = removeProviderKeySchema.parse(raw)
    await requireDurableHost().providers.removeProviderKey(provider)
  })

  ipcMain.handle(IPC.LOGIN_PROVIDER, async (_event, raw: unknown): Promise<void> => {
    const { providerId } = loginProviderSchema.parse(raw)
    requireDurableHost().providers.loginProvider(providerId)
  })

  ipcMain.handle(IPC.LOGOUT_PROVIDER, async (_event, raw: unknown): Promise<void> => {
    const { providerId } = logoutProviderSchema.parse(raw)
    await requireDurableHost().providers.logoutProvider(providerId)
  })

  ipcMain.handle(IPC.RESOLVE_PROVIDER_PROMPT, (_event, raw: unknown): void => {
    const { providerId, value } = resolveProviderPromptSchema.parse(raw)
    requireDurableHost().providers.resolveProviderPrompt(providerId, value)
  })

  ipcMain.handle(IPC.GET_CUSTOM_PROVIDERS, (): CustomProviderInfo[] => {
    const { providers = {} } = readModelsJson(getAgentDir())
    return Object.entries(providers).map(([id, cfg]) => ({
      id,
      name: cfg.name ?? id,
      baseUrl: cfg.baseUrl ?? '',
      modelCount: Array.isArray(cfg.models) ? cfg.models.length : 0,
      hasApiKey: Boolean(cfg.apiKey),
    }))
  })

  ipcMain.handle(IPC.ADD_CUSTOM_PROVIDER, (_event, raw: unknown): void => {
    const provider = customProviderSchema.parse(raw)
    const agentDir = getAgentDir()
    const modelsJson = readModelsJson(agentDir)
    const entry: ModelsJsonProviderEntry = {
      baseUrl: provider.baseUrl,
      api: 'openai-completions',
      models: provider.models.map((m) => (m.name ? { id: m.id, name: m.name } : { id: m.id })),
    }
    if (provider.name) entry.name = provider.name
    if (provider.apiKey) entry.apiKey = provider.apiKey
    if (provider.headers && Object.keys(provider.headers).length > 0) {
      entry.headers = provider.headers
    }
    modelsJson.providers ??= {}
    modelsJson.providers[provider.id] = entry
    writeModelsJson(agentDir, modelsJson)
    void getDurableMainHost()?.providers.reloadCustomProviders()
  })

  ipcMain.handle(IPC.REMOVE_CUSTOM_PROVIDER, (_event, raw: unknown): void => {
    const { id } = removeCustomProviderSchema.parse(raw)
    const agentDir = getAgentDir()
    const modelsJson = readModelsJson(agentDir)
    if (modelsJson.providers) delete modelsJson.providers[id]
    writeModelsJson(agentDir, modelsJson)
    void getDurableMainHost()?.providers.reloadCustomProviders()
  })
}
