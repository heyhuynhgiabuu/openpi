import { z } from 'zod'
import {
  authImportPreviewSchema,
  authImportResultSchema,
  conversationPermissionStateSchema,
  customizationsInventorySchema,
  customProviderInfoSchema,
  permissionRuleSchema,
  permissionSettingsSnapshotSchema,
  providerInfoSchema,
  settingsResultSchema,
  slashCommandItemSchema,
  themeTokensSchema,
  webToolsMutationResultSchema,
  webToolsStatusSchema,
  workspaceTrustResultSchema,
  type AddPermissionRuleInput,
  type ArchiveSessionsResult,
  type CustomProvider,
  type DeleteSessionsResult,
  type PermissionMode,
  type PermissionScope,
  type PiSettings,
  type SaveWebSearchConfigRequest,
  type ThemeColors,
  type ThemeTokens,
  type WorkspaceSummaryInfo,
} from '../ipc'
import { DaemonRpcError } from './daemonClient'
import type { WebTabState } from './webOpenPiState'

const updatedCountSchema = z.object({ updated: z.number().int().nonnegative() })
const deletedCountSchema = z.object({ deleted: z.number().int().nonnegative() })
const prefValueSchema = z.string().nullable()
const durableArchivedRowSchema = z.object({
  path: z.string(),
  title: z.string(),
  workspacePath: z.string(),
  archivedAt: z.string(),
})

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
      client.rpc('workspaces.setTrust', { cwd, trusted }, workspaceTrustResultSchema),

    checkPathProtection: async () => ({
      protected: false,
      level: null,
      rule: null,
      reason: null,
    }),

    getCustomizations: () =>
      client.rpc('customizations.list', currentCwdParam(), customizationsInventorySchema),

    listPromptTemplates: async () => [],
    listSlashCommands: () =>
      client.rpc('sessions.slashCommands', currentCwdParam(), z.array(slashCommandItemSchema)),

    getSettings: () => client.rpc('settings.get', currentCwdParam(), settingsResultSchema),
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
      client.rpc(
        'themes.readTokens',
        { filePath, ...currentCwdParam() },
        themeTokensSchema.nullable()
      ),

    readThemeColors: async (filePath: string): Promise<ThemeColors | null> => {
      const tokens = await client.rpc(
        'themes.readTokens',
        { filePath, ...currentCwdParam() },
        themeTokensSchema.nullable()
      )
      return toThemeColors(tokens)
    },

    archiveSessions: async (paths: string[]): Promise<ArchiveSessionsResult> => {
      const res = await client.rpc('sessions.archive', { paths }, updatedCountSchema)
      return { archived: res.updated, skipped: Math.max(0, paths.length - res.updated) }
    },
    listArchivedSessions: async () => {
      const rows = await client.rpc('sessions.listArchived', {}, z.array(durableArchivedRowSchema))
      return rows.map((item) => {
        const parsedTime = Date.parse(item.archivedAt)
        return {
          archivedPath: item.path,
          originalPath: item.path,
          title: item.title,
          workspaceName: baseName(item.workspacePath),
          archivedAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
        }
      })
    },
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

    getProviders: () => client.rpc('providers.list', {}, z.array(providerInfoSchema)),
    setProviderKey: async (provider: string, apiKey: string): Promise<void> => {
      await client.rpc('providers.setKey', { provider, apiKey })
    },
    removeProviderKey: async (provider: string): Promise<void> => {
      await client.rpc('providers.removeKey', { provider })
    },
    getCustomProviders: () =>
      client.rpc('providers.customList', {}, z.array(customProviderInfoSchema)),
    addCustomProvider: async (provider: CustomProvider): Promise<void> => {
      await client.rpc('providers.addCustom', { ...provider })
    },
    removeCustomProvider: async (id: string): Promise<void> => {
      await client.rpc('providers.removeCustom', { id })
    },
    previewAuthImport: () => client.rpc('providers.previewAuthImport', {}, authImportPreviewSchema),
    importAuthJson: (options?: { overwrite?: boolean }) =>
      client.rpc('providers.importAuthJson', options ?? {}, authImportResultSchema),

    getWebToolsStatus: () => client.rpc('webTools.getConfig', {}, webToolsStatusSchema),
    saveWebSearchConfig: (input: SaveWebSearchConfigRequest) =>
      client.rpc('webTools.saveConfig', { ...input }, webToolsMutationResultSchema),
    clearWebSearchConfig: () =>
      client.rpc('webTools.clearConfig', {}, webToolsMutationResultSchema),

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

    getPermissionSettings: () =>
      client.rpc('permissions.getSettings', {}, permissionSettingsSnapshotSchema),
    setDefaultPermissionMode: (scope: PermissionScope, mode: PermissionMode) =>
      client.rpc('permissions.setDefaultMode', { scope, mode }, permissionSettingsSnapshotSchema),
    addPermissionRule: (input: AddPermissionRuleInput) =>
      client.rpc('permissions.addRule', { ...input }, permissionRuleSchema),
    deletePermissionRule: (id: string) => client.rpc('permissions.removeRule', { id }, z.boolean()),
    getConversationPermission: () => {
      const conversationId = state.activeConversationId
      if (conversationId === null) {
        return Promise.reject(new Error('No active session'))
      }
      return client.rpc(
        'permissions.getConversation',
        { conversationId },
        conversationPermissionStateSchema
      )
    },
    setConversationPermissionMode: (mode: PermissionMode | null) => {
      const conversationId = state.activeConversationId
      if (conversationId === null) {
        return Promise.reject(new Error('No active session'))
      }
      return client.rpc(
        'permissions.setConversationMode',
        { conversationId, mode },
        conversationPermissionStateSchema
      )
    },
  }
}
