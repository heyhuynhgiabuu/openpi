import { z } from 'zod'
import type {
  AddPermissionRuleInput,
  ArchivedSessionItem,
  ArchiveSessionsResult,
  AuthImportPreview,
  AuthImportResult,
  ConversationPermissionState,
  CustomizationsInventory,
  CustomProvider,
  CustomProviderInfo,
  DeleteSessionsResult,
  PermissionMode,
  PermissionRule,
  PermissionScope,
  PermissionSettingsSnapshot,
  PiSettings,
  ProviderInfo,
  SaveWebSearchConfigRequest,
  SettingsResult,
  SlashCommandItem,
  ThemeColors,
  ThemeTokens,
  WebToolsMutationResult,
  WebToolsStatus,
  WorkspaceSummaryInfo,
  WorkspaceTrustResult,
} from '../ipc'
import { DaemonRpcError } from './daemonClient'
import type { WebTabState } from './webOpenPiState'

const updatedCountSchema = z.object({ updated: z.number().int().nonnegative() })
const deletedCountSchema = z.object({ deleted: z.number().int().nonnegative() })
const prefValueSchema = z.string().nullable()

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter((part) => part.length > 0)
  return parts[parts.length - 1] ?? filePath
}

function toThemeColors(tokens: ThemeTokens | null): ThemeColors | null {
  if (!tokens) return null
  const c = tokens.colors
  return {
    accent: c.accent ?? null,
    border: c.border ?? null,
    userMessageBg: c.userMessageBg ?? null,
    toolSuccessBg: c.toolSuccessBg ?? null,
    toolErrorBg: c.toolErrorBg ?? null,
    syntaxKeyword: c.syntaxKeyword ?? null,
    syntaxString: c.syntaxString ?? null,
    mdHeading: c.mdHeading ?? null,
  }
}

export function createWebResourceMethods(state: WebTabState) {
  const { client } = state
  const currentCwdParam = () => (state.activeRootCwd ? { cwd: state.activeRootCwd } : {})

  return {
    getWorkspaceSummary: async (cwd: string): Promise<WorkspaceSummaryInfo> => ({
      cwd,
      displayName: baseName(cwd),
      branch: null,
      lastModifiedAt: null,
    }),

    setWorkspaceTrust: (cwd: string, trusted: boolean) =>
      client.rpc<WorkspaceTrustResult>('workspaces.setTrust', { cwd, trusted }),

    checkPathProtection: async () => ({
      protected: false,
      level: null,
      rule: null,
      reason: null,
    }),

    getCustomizations: () =>
      client.rpc<CustomizationsInventory>('customizations.list', currentCwdParam()),

    listPromptTemplates: async () => [],
    listSlashCommands: () =>
      client.rpc<SlashCommandItem[]>('sessions.slashCommands', currentCwdParam()),

    getSettings: () => client.rpc<SettingsResult>('settings.get', currentCwdParam()),
    saveSettings: async (scope: 'global' | 'project', settings: PiSettings): Promise<void> => {
      await client.rpc('settings.save', { scope, settings, ...currentCwdParam() })
    },

    openExternal: async (url: string): Promise<void> => {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        throw new Error('Invalid external URL')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https links can be opened in Web mode')
      }
      if (typeof window !== 'undefined') {
        window.open(parsed.toString(), '_blank', 'noopener,noreferrer')
      }
    },

    readThemeTokens: (filePath: string) =>
      client.rpc<ThemeTokens | null>('themes.readTokens', { filePath, ...currentCwdParam() }),

    readThemeColors: async (filePath: string): Promise<ThemeColors | null> => {
      const tokens = await client.rpc<ThemeTokens | null>('themes.readTokens', {
        filePath,
        ...currentCwdParam(),
      })
      return toThemeColors(tokens)
    },

    archiveSessions: async (paths: string[]): Promise<ArchiveSessionsResult> => {
      const res = await client.rpc('sessions.archive', { paths }, updatedCountSchema)
      return { archived: res.updated, skipped: Math.max(0, paths.length - res.updated) }
    },
    listArchivedSessions: () => client.rpc<ArchivedSessionItem[]>('sessions.listArchived'),
    unarchiveSessions: async (paths: string[]): Promise<void> => {
      await client.rpc('sessions.unarchive', { paths })
    },
    deleteSessions: async (paths: string[]): Promise<DeleteSessionsResult> => {
      const res = await client.rpc('sessions.delete', { paths }, deletedCountSchema)
      return { deleted: res.deleted, failed: Math.max(0, paths.length - res.deleted) }
    },
    deleteSession: async (filePath: string): Promise<DeleteSessionsResult> => {
      const res = await client.rpc('sessions.delete', { paths: [filePath] }, deletedCountSchema)
      return { deleted: res.deleted, failed: res.deleted > 0 ? 0 : 1 }
    },

    getProviders: () => client.rpc<ProviderInfo[]>('providers.list'),
    setProviderKey: async (provider: string, apiKey: string): Promise<void> => {
      await client.rpc('providers.setKey', { provider, apiKey })
    },
    removeProviderKey: async (provider: string): Promise<void> => {
      await client.rpc('providers.removeKey', { provider })
    },
    getCustomProviders: () => client.rpc<CustomProviderInfo[]>('providers.customList'),
    addCustomProvider: async (provider: CustomProvider): Promise<void> => {
      await client.rpc('providers.addCustom', { ...provider })
    },
    removeCustomProvider: async (id: string): Promise<void> => {
      await client.rpc('providers.removeCustom', { id })
    },
    previewAuthImport: () => client.rpc<AuthImportPreview>('providers.previewAuthImport'),
    importAuthJson: (options?: { overwrite?: boolean }) =>
      client.rpc<AuthImportResult>('providers.importAuthJson', options ?? {}),

    getWebToolsStatus: () => client.rpc<WebToolsStatus>('webTools.getConfig'),
    saveWebSearchConfig: (input: SaveWebSearchConfigRequest) =>
      client.rpc<WebToolsMutationResult>('webTools.saveConfig', { ...input }),
    clearWebSearchConfig: () => client.rpc<WebToolsMutationResult>('webTools.clearConfig'),

    getPref: async (key: string): Promise<string | null> => {
      try {
        return await client.rpc('prefs.get', { key }, prefValueSchema)
      } catch (err) {
        if (
          err instanceof DaemonRpcError &&
          err.status === 403 &&
          err.code === 'forbidden_pref_key'
        ) {
          return null
        }
        throw err
      }
    },
    setPref: async (key: string, value: string): Promise<void> => {
      try {
        await client.rpc('prefs.set', { key, value })
      } catch (err) {
        if (
          err instanceof DaemonRpcError &&
          err.status === 403 &&
          err.code === 'forbidden_pref_key'
        ) {
          return
        }
        throw err
      }
    },

    getPermissionSettings: () => client.rpc<PermissionSettingsSnapshot>('permissions.getSettings'),
    setDefaultPermissionMode: (scope: PermissionScope, mode: PermissionMode) =>
      client.rpc<PermissionSettingsSnapshot>('permissions.setDefaultMode', { scope, mode }),
    addPermissionRule: (input: AddPermissionRuleInput) =>
      client.rpc<PermissionRule>('permissions.addRule', { ...input }),
    deletePermissionRule: (id: string) => client.rpc<boolean>('permissions.removeRule', { id }),
    getConversationPermission: () => {
      const conversationId = state.activeConversationId
      if (conversationId === null) {
        return Promise.reject(new Error('No active session'))
      }
      return client.rpc<ConversationPermissionState>('permissions.getConversation', {
        conversationId,
      })
    },
    setConversationPermissionMode: (mode: PermissionMode | null) => {
      const conversationId = state.activeConversationId
      if (conversationId === null) {
        return Promise.reject(new Error('No active session'))
      }
      return client.rpc<ConversationPermissionState>('permissions.setConversationMode', {
        conversationId,
        mode,
      })
    },
  }
}
