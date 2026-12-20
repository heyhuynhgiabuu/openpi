import fs from 'node:fs'
import path from 'node:path'
import type { IpcMain } from 'electron'
import type { AuthImportPreview, AuthImportResult, ModelInfo } from '../../src/lib/ipc'
import {
  authImportPreviewSchema,
  authImportResultSchema,
  cancelProviderLoginSchema,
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
  setOrchestratorSchema,
  setProviderKeySchema,
  setThinkingSchema,
} from '../../src/lib/ipc'
import { getAgentDir } from '../services/shellEnv'
import { createRequestId, getDurableMainHost, getSessionState } from '../session/sessionHost'
import { customProviderEntry, type ModelsJsonProviderEntry } from './customProviderEntry'
import {
  handleDeferredSetModel,
  handleDeferredSetOrchestrator,
  handleDeferredSetThinking,
  type DeferredProviderOptions,
} from './deferredProviderOps'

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

export type RegisterProviderHandlersOptions = DeferredProviderOptions

export function registerProviderHandlers(
  ipcMain: IpcMain,
  options?: RegisterProviderHandlersOptions
): void {
  ipcMain.handle(IPC.GET_MODELS, async (): Promise<ModelInfo[]> => {
    return requireDurableHost().providers.getModels()
  })

  ipcMain.handle(IPC.SET_MODEL, async (event, raw: unknown) => {
    const { provider, modelId, thinkingLevel } = setModelSchema.parse(raw)
    if (!getSessionState()) {
      await handleDeferredSetModel(event.sender, { provider, modelId, thinkingLevel })
      return
    }
    const cmd: { type: 'set_model'; provider: string; modelId: string; thinkingLevel?: string } = {
      type: 'set_model',
      provider,
      modelId,
    }
    if (thinkingLevel) cmd.thinkingLevel = thinkingLevel
    getDurableMainHost()?.sendCommand(cmd)
  })

  ipcMain.handle(IPC.SET_THINKING, async (event, raw: unknown) => {
    const { level } = setThinkingSchema.parse(raw)
    if (!getSessionState()) {
      await handleDeferredSetThinking(event.sender, level, options)
      return
    }
    getDurableMainHost()?.sendCommand({ type: 'set_thinking', level })
  })

  ipcMain.handle(IPC.SET_ORCHESTRATOR, async (event, raw: unknown) => {
    const parsed = setOrchestratorSchema.parse(raw)
    if (!getSessionState()) {
      await handleDeferredSetOrchestrator(event.sender, parsed, options)
      return
    }
    await requireDurableHost().requestCommand({
      type: 'set_orchestrator',
      requestId: createRequestId(),
      ...parsed,
    })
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

  ipcMain.handle(IPC.CANCEL_PROVIDER_LOGIN, (_event, raw?: unknown): void => {
    const { providerId } = cancelProviderLoginSchema.parse(raw)
    requireDurableHost().providers.cancelProviderLogin(providerId)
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
    modelsJson.providers ??= {}
    modelsJson.providers[provider.id] = customProviderEntry(provider)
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
