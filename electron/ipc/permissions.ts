import type { BrowserWindow, IpcMain } from 'electron'
import { z } from 'zod'
import { IPC } from '../../src/lib/ipc'
import {
  addPermissionRuleInputSchema,
  DEFAULT_PERMISSION_MODE,
  permissionModeSchema,
  permissionScopeSchema,
  type ConversationPermissionState,
  type PermissionScope,
  type PermissionSettingsSnapshot,
  type SandboxStatus,
} from '../../src/lib/permissionTypes'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { probeMacosSandbox } from '../services/macosSandbox'
import type { PermissionStore } from '../services/permissionStore'
import type { DurableMainHost } from '../session/durableMainTypes'

const REMOTE_SANDBOX_STATUS: SandboxStatus = {
  active: false,
  backend: 'none',
  scope: 'none',
  reason: 'Remote SSH commands run on the remote host without a local macOS sandbox.',
}

const setDefaultModeArgsSchema = z.object({
  scope: permissionScopeSchema,
  mode: permissionModeSchema,
})

const deleteRuleArgsSchema = z.object({
  id: z.string().min(1),
})

const setConversationModeArgsSchema = z.object({
  mode: permissionModeSchema.nullable(),
})

export function registerPermissionsIpc(deps: {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  getPermissionStore: () => PermissionStore | null
  getDurableMainHost: () => DurableMainHost | null
  getActiveCwd: () => string | null
  isNetworkEgressEnabled?: () => boolean
}): void {
  const localSandboxStatus = (): SandboxStatus =>
    probeMacosSandbox({ networkEgress: deps.isNetworkEgressEnabled?.() ?? false })
  const sandboxStatusForScope = (scope: PermissionScope): SandboxStatus =>
    scope === 'remote' ? REMOTE_SANDBOX_STATUS : localSandboxStatus()
  const emitChanged = (): void => {
    const win = deps.getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC.PERMISSIONS_CHANGED)
    }
  }
  deps.getPermissionStore()?.onChange(emitChanged)

  deps.ipcMain.handle(IPC.PERMISSIONS_GET_SETTINGS, (): PermissionSettingsSnapshot => {
    const store = deps.getPermissionStore()
    const snapshot = store
      ? store.getSnapshot()
      : { localMode: DEFAULT_PERMISSION_MODE, remoteMode: DEFAULT_PERMISSION_MODE, rules: [] }
    return { ...snapshot, sandbox: localSandboxStatus() }
  })

  deps.ipcMain.handle(IPC.PERMISSIONS_SET_DEFAULT_MODE, async (_event, rawArgs) => {
    const store = deps.getPermissionStore()
    if (!store) throw new Error('Permission store is not ready')
    const { scope, mode } = setDefaultModeArgsSchema.parse(rawArgs)
    const snapshot = await store.setDefaultMode(scope, mode)
    return { ...snapshot, sandbox: localSandboxStatus() }
  })

  deps.ipcMain.handle(IPC.PERMISSIONS_ADD_RULE, async (_event, rawInput) => {
    const store = deps.getPermissionStore()
    if (!store) throw new Error('Permission store is not ready')
    const input = addPermissionRuleInputSchema.parse(rawInput)
    return store.addRule(input)
  })

  deps.ipcMain.handle(IPC.PERMISSIONS_DELETE_RULE, async (_event, rawArgs) => {
    const store = deps.getPermissionStore()
    if (!store) throw new Error('Permission store is not ready')
    const { id } = deleteRuleArgsSchema.parse(rawArgs)
    return store.deleteRule(id)
  })

  deps.ipcMain.handle(
    IPC.PERMISSIONS_GET_CONVERSATION,
    async (): Promise<ConversationPermissionState> => {
      const cwd = deps.getActiveCwd()
      const host = deps.getDurableMainHost()
      const state = host ? await host.getActiveConversationPermission(cwd) : null
      if (state) return { ...state, sandbox: sandboxStatusForScope(state.scope) }
      const scope = cwd && isRemoteWorkspaceKey(cwd) ? 'remote' : 'local'
      const defaultMode =
        deps.getPermissionStore()?.getDefaultMode(scope) ?? DEFAULT_PERMISSION_MODE
      return {
        conversationId: null,
        scope,
        effectiveMode: defaultMode,
        overrideMode: null,
        defaultMode,
        sandbox: sandboxStatusForScope(scope),
      }
    }
  )

  deps.ipcMain.handle(
    IPC.PERMISSIONS_SET_CONVERSATION_MODE,
    async (_event, rawArgs): Promise<ConversationPermissionState> => {
      const { mode } = setConversationModeArgsSchema.parse(rawArgs)
      const cwd = deps.getActiveCwd()
      const host = deps.getDurableMainHost()
      const state = host ? await host.setActiveConversationPermissionMode(mode, cwd) : null
      if (state) {
        emitChanged()
        return { ...state, sandbox: sandboxStatusForScope(state.scope) }
      }
      const scope = cwd && isRemoteWorkspaceKey(cwd) ? 'remote' : 'local'
      const defaultMode =
        deps.getPermissionStore()?.getDefaultMode(scope) ?? DEFAULT_PERMISSION_MODE
      return {
        conversationId: null,
        scope,
        effectiveMode: mode ?? defaultMode,
        overrideMode: mode === defaultMode ? null : mode,
        defaultMode,
        sandbox: sandboxStatusForScope(scope),
      }
    }
  )
}
