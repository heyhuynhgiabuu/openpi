import fs from 'node:fs'
import path from 'node:path'
import { getSupportedThinkingLevels, type Api, type Model } from '@earendil-works/pi-ai'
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
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { executeAuthJsonImport, previewAuthJsonImport } from '../services/credentials/authImport'
import type { SafeStorageCredentialStore } from '../services/credentials/credentialStore'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import {
  markProviderDisconnected,
  resolveDefaultSessionDefaults,
  unmarkProviderDisconnected,
} from './durableAuthSync'
import { createProviderOAuthFlow } from './providerOAuthFlow'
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
    thinkingLevels: getSupportedThinkingLevels(model),
  }
}

export interface DurableMainProvidersDeps {
  getAgentDir: () => string
  sessionIndex?: SessionIndexStore
  getCredentialStore: () => Promise<SafeStorageCredentialStore>
  getModelsRuntime: () => Promise<OpenPiModelsRuntime>
  emitLoginEvent: (event: ProviderLoginEvent) => void
  onLoginSettled?: (providerId: string) => void
  openExternal?: (url: string) => Promise<void> | void
  onError?: (message: string) => void
}

export interface DurableMainProviders {
  getModels(): Promise<ModelInfo[]>
  resolveDefaultSession(
    cwd?: string
  ): Promise<{ model: ModelInfo | null; thinkingLevel: string | null }>
  getProviders(): Promise<ProviderInfo[]>
  previewAuthImport(): Promise<AuthImportPreview>
  importAuthJson(overwrite?: boolean): Promise<AuthImportResult>
  setProviderKey(provider: string, apiKey: string): Promise<void>
  removeProviderKey(provider: string): Promise<void>
  loginProvider(providerId: string): void
  cancelProviderLogin(providerId?: string): void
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
  const oauthFlow = createProviderOAuthFlow({
    getModelsRuntime: deps.getModelsRuntime,
    emitLoginEvent: deps.emitLoginEvent,
    openExternal: deps.openExternal,
    onLoginSuccess: async (providerId) => {
      if (deps.sessionIndex) await unmarkProviderDisconnected(deps.sessionIndex, providerId)
    },
    onSettled: deps.onLoginSettled,
    onError: deps.onError,
  })

  const scan = (cwd?: string) => {
    const isRemote = cwd ? isRemoteWorkspaceKey(cwd) : false
    return scanDurableResources({
      userAgentDir: deps.getAgentDir(),
      workspacePath: isRemote ? null : (cwd ?? null),
      projectTrusted:
        !isRemote && cwd && deps.sessionIndex ? deps.sessionIndex.isWorkspaceTrusted(cwd) : false,
    })
  }

  return {
    async getModels(): Promise<ModelInfo[]> {
      const runtime = await deps.getModelsRuntime()
      const available = await runtime.getAvailableModels()
      return available.map(toModelInfo)
    },

    async resolveDefaultSession(cwd?: string) {
      const isRemote = cwd ? isRemoteWorkspaceKey(cwd) : false
      return resolveDefaultSessionDefaults({
        runtime: await deps.getModelsRuntime(),
        agentDir: deps.getAgentDir(),
        cwd: isRemote ? undefined : cwd,
        projectTrusted:
          !isRemote && cwd && deps.sessionIndex ? deps.sessionIndex.isWorkspaceTrusted(cwd) : false,
      })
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
      oauthFlow.loginProvider(providerId)
    },

    cancelProviderLogin(providerId?: string): void {
      oauthFlow.cancelProviderLogin(providerId)
    },

    async logoutProvider(providerId: string): Promise<void> {
      oauthFlow.cancelProviderLogin(providerId)
      await oauthFlow.waitForLoginSettled(providerId)
      const runtime = await deps.getModelsRuntime()
      await runtime.logout(providerId)
      if (deps.sessionIndex) await markProviderDisconnected(deps.sessionIndex, providerId)
    },

    resolveProviderPrompt(providerId: string, value: string): void {
      oauthFlow.resolveProviderPrompt(providerId, value)
    },

    async reloadCustomProviders(): Promise<void> {
      const runtime = await deps.getModelsRuntime()
      runtime.reloadCustomProviders()
    },

    listPromptTemplates(cwd?: string): PromptTemplate[] {
      return scan(cwd)
        .prompts.map((p) =>
          p.argumentHint
            ? { name: p.name, description: p.description, argHint: p.argumentHint }
            : { name: p.name, description: p.description }
        )
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    listSlashCommands(cwd?: string): SlashCommandItem[] {
      const scanned = scan(cwd)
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
        items.push({ name: `skill:${s.name}`, description: s.description, source: 'skill' })
      }
      return items
    },

    listSkills(cwd?: string): SkillItem[] {
      return scan(cwd)
        .skills.map((s) => ({
          name: s.name,
          description: s.description,
          path: s.baseDir,
          scope: s.scope,
          tags: [],
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },

    readSkillFile(filePath: string, cwd?: string): string | null {
      const resolvedTarget = path.resolve(filePath)
      const matched = scan(cwd).skills.find((s) => {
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
      oauthFlow.cancelAllLogins()
    },
  }
}
