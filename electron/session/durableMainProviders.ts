import fs from 'node:fs'
import path from 'node:path'
import type { Api, AuthInteraction, Model } from '@earendil-works/pi-ai'
import type {
  AuthImportPreview,
  AuthImportResult,
  ModelInfo,
  PromptTemplate,
  ProviderInfo,
  ProviderLoginEvent,
  SkillItem,
  SlashCommandItem,
} from '../../src/lib/ipc'
import { scanDurableResources } from '../pi/durable/resourceScanner'
import { executeAuthJsonImport, previewAuthJsonImport } from '../services/credentials/authImport'
import type { SafeStorageCredentialStore } from '../services/credentials/credentialStore'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { markProviderDisconnected, unmarkProviderDisconnected } from './durableAuthSync'
import type { SessionIndexStore } from './sessionIndex'

/**
 * Main-process provider, model, OAuth login, and filesystem resource operations for
 * `DurableMainHost`. Zero sidecar spawned.
 */

export function toModelInfo(model: Model<Api>): ModelInfo {
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    reasoning: model.reasoning ?? false,
    contextWindow: model.contextWindow ?? 0,
  }
}

export interface DurableMainProvidersDeps {
  getAgentDir: () => string
  sessionIndex?: SessionIndexStore
  getCredentialStore: () => Promise<SafeStorageCredentialStore>
  getModelsRuntime: () => Promise<OpenPiModelsRuntime>
  emitLoginEvent: (event: ProviderLoginEvent) => void
  onError?: (message: string) => void
}

export interface DurableMainProviders {
  getModels(): Promise<ModelInfo[]>
  resolveDefaultModel(): Promise<ModelInfo | null>
  getProviders(): Promise<ProviderInfo[]>
  previewAuthImport(): Promise<AuthImportPreview>
  importAuthJson(overwrite?: boolean): Promise<AuthImportResult>
  setProviderKey(provider: string, apiKey: string): Promise<void>
  removeProviderKey(provider: string): Promise<void>
  loginProvider(providerId: string): void
  logoutProvider(providerId: string): Promise<void>
  resolveProviderPrompt(providerId: string, value: string): void
  reloadCustomProviders(): Promise<void>
  listPromptTemplates(cwd?: string): PromptTemplate[]
  listSlashCommands(cwd?: string): SlashCommandItem[]
  listSkills(cwd?: string): SkillItem[]
  readSkillFile(filePath: string, cwd?: string): string | null
  cancelAllLogins(): void
}

export function createDurableMainProviders(deps: DurableMainProvidersDeps): DurableMainProviders {
  const pendingPrompts = new Map<string, (value: string) => void>()

  function waitForPrompt(providerId: string, event: ProviderLoginEvent): Promise<string> {
    deps.emitLoginEvent(event)
    return new Promise<string>((resolve) => {
      pendingPrompts.set(providerId, resolve)
    })
  }

  return {
    async getModels(): Promise<ModelInfo[]> {
      const runtime = await deps.getModelsRuntime()
      const available = await runtime.getAvailableModels()
      return available.map(toModelInfo)
    },

    async resolveDefaultModel(): Promise<ModelInfo | null> {
      const runtime = await deps.getModelsRuntime()
      const settings = createOpenPiSettingsStore({ agentDir: deps.getAgentDir() })
      const chosen = await runtime.chooseModel(settings)
      if (!chosen) return null
      const model = runtime.models.getModel(chosen.provider, chosen.modelId)
      return model ? toModelInfo(model) : null
    },

    async getProviders(): Promise<ProviderInfo[]> {
      const runtime = await deps.getModelsRuntime()
      const statuses = await runtime.getProviderStatuses()
      return statuses.map((s) => {
        const info: ProviderInfo = {
          id: s.id,
          displayName: s.displayName,
          configured: s.configured,
          modelCount: s.modelCount,
          authMethods: s.authMethods,
        }
        if (s.source) info.source = s.source
        if (s.credentialType) info.credentialType = s.credentialType
        return info
      })
    },

    async previewAuthImport(): Promise<AuthImportPreview> {
      const store = await deps.getCredentialStore()
      return previewAuthJsonImport({
        authPath: path.join(deps.getAgentDir(), 'auth.json'),
        store,
      })
    },

    async importAuthJson(overwrite?: boolean): Promise<AuthImportResult> {
      const store = await deps.getCredentialStore()
      const result = await executeAuthJsonImport({
        authPath: path.join(deps.getAgentDir(), 'auth.json'),
        store,
        overwrite,
      })
      if (deps.sessionIndex) {
        for (const id of result.imported) await unmarkProviderDisconnected(deps.sessionIndex, id)
      }
      return result
    },

    async setProviderKey(provider: string, apiKey: string): Promise<void> {
      const runtime = await deps.getModelsRuntime()
      await runtime.setApiKey(provider, apiKey)
      if (deps.sessionIndex) await unmarkProviderDisconnected(deps.sessionIndex, provider)
    },

    async removeProviderKey(provider: string): Promise<void> {
      const runtime = await deps.getModelsRuntime()
      await runtime.logout(provider)
      if (deps.sessionIndex) await markProviderDisconnected(deps.sessionIndex, provider)
    },

    loginProvider(providerId: string): void {
      void (async () => {
        try {
          const runtime = await deps.getModelsRuntime()
          const interaction: AuthInteraction = {
            prompt: (prompt) => {
              if (prompt.type === 'select') {
                return waitForPrompt(providerId, {
                  type: 'select',
                  message: prompt.message,
                  options: prompt.options.map((opt) => ({ id: opt.id, label: opt.label })),
                })
              }
              const promptEvent: Extract<ProviderLoginEvent, { type: 'prompt' }> = {
                type: 'prompt',
                message: prompt.message,
              }
              if (prompt.placeholder) promptEvent.placeholder = prompt.placeholder
              return waitForPrompt(providerId, promptEvent)
            },
            notify: (event) => {
              if (event.type === 'auth_url') {
                deps.emitLoginEvent(
                  event.instructions
                    ? { type: 'auth', url: event.url, instructions: event.instructions }
                    : { type: 'auth', url: event.url }
                )
              } else if (event.type === 'progress' || event.type === 'info') {
                deps.emitLoginEvent({ type: 'progress', message: event.message })
              } else if (event.type === 'device_code') {
                const codeEvent: Extract<ProviderLoginEvent, { type: 'device_code' }> = {
                  type: 'device_code',
                  verificationUri: event.verificationUri,
                  userCode: event.userCode,
                }
                if (event.intervalSeconds !== undefined) {
                  codeEvent.intervalSeconds = event.intervalSeconds
                }
                if (event.expiresInSeconds !== undefined) {
                  codeEvent.expiresInSeconds = event.expiresInSeconds
                }
                deps.emitLoginEvent(codeEvent)
              }
            },
          }
          await runtime.loginOAuth(providerId, interaction)
          if (deps.sessionIndex) await unmarkProviderDisconnected(deps.sessionIndex, providerId)
          deps.emitLoginEvent({ type: 'success' })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          deps.emitLoginEvent({ type: 'error', message })
          deps.onError?.(`[providers] OAuth login failed for ${providerId}: ${message}`)
        } finally {
          pendingPrompts.delete(providerId)
        }
      })()
    },

    async logoutProvider(providerId: string): Promise<void> {
      const runtime = await deps.getModelsRuntime()
      await runtime.logout(providerId)
      if (deps.sessionIndex) await markProviderDisconnected(deps.sessionIndex, providerId)
    },

    resolveProviderPrompt(providerId: string, value: string): void {
      const resolver = pendingPrompts.get(providerId)
      if (!resolver) return
      pendingPrompts.delete(providerId)
      resolver(value)
    },

    async reloadCustomProviders(): Promise<void> {
      const runtime = await deps.getModelsRuntime()
      runtime.reloadCustomProviders()
    },

    listPromptTemplates(cwd?: string): PromptTemplate[] {
      const scanned = scanDurableResources({
        userAgentDir: deps.getAgentDir(),
        workspacePath: cwd ?? null,
      })
      return scanned.prompts
        .map((p) => {
          const item: PromptTemplate = { name: p.name, description: p.description }
          if (p.argumentHint) item.argHint = p.argumentHint
          return item
        })
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    listSlashCommands(cwd?: string): SlashCommandItem[] {
      const scanned = scanDurableResources({
        userAgentDir: deps.getAgentDir(),
        workspacePath: cwd ?? null,
      })
      const items: SlashCommandItem[] = []
      for (const p of scanned.prompts) {
        const item: SlashCommandItem = {
          name: p.name,
          description: p.description,
          source: 'prompt',
        }
        if (p.argumentHint) item.argHint = p.argumentHint
        items.push(item)
      }
      for (const s of scanned.skills) {
        items.push({
          name: `skill:${s.name}`,
          description: s.description,
          source: 'skill',
        })
      }
      return items
    },

    listSkills(cwd?: string): SkillItem[] {
      const scanned = scanDurableResources({
        userAgentDir: deps.getAgentDir(),
        workspacePath: cwd ?? null,
      })
      return scanned.skills
        .map((s) => ({
          name: s.name,
          description: s.description,
          path: s.baseDir,
          scope: s.scope,
          tags: [],
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    readSkillFile(filePath: string, cwd?: string): string | null {
      const scanned = scanDurableResources({
        userAgentDir: deps.getAgentDir(),
        workspacePath: cwd ?? null,
      })
      const resolvedTarget = path.resolve(filePath)
      const matched = scanned.skills.find((s) => {
        const skillDir = path.resolve(s.baseDir)
        const skillFile = path.resolve(s.filePath)
        return resolvedTarget === skillFile || resolvedTarget === path.join(skillDir, 'SKILL.md')
      })
      if (!matched) return null
      try {
        return fs.readFileSync(matched.filePath, 'utf-8')
      } catch {
        return null
      }
    },

    cancelAllLogins(): void {
      pendingPrompts.clear()
    },
  }
}
