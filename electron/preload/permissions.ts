import { ipcRenderer } from 'electron'
import {
  IPC,
  type AddPermissionRuleInput,
  type ConversationPermissionState,
  type PermissionMode,
  type PermissionRule,
  type PermissionScope,
  type PermissionSettingsSnapshot,
} from '../../src/lib/ipc'

export const permissionsApi = {
  getPermissionSettings: (): Promise<PermissionSettingsSnapshot> =>
    ipcRenderer.invoke(IPC.PERMISSIONS_GET_SETTINGS),

  setDefaultPermissionMode: (
    scope: PermissionScope,
    mode: PermissionMode
  ): Promise<PermissionSettingsSnapshot> =>
    ipcRenderer.invoke(IPC.PERMISSIONS_SET_DEFAULT_MODE, { scope, mode }),

  addPermissionRule: (input: AddPermissionRuleInput): Promise<PermissionRule> =>
    ipcRenderer.invoke(IPC.PERMISSIONS_ADD_RULE, input),

  deletePermissionRule: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.PERMISSIONS_DELETE_RULE, { id }),

  getConversationPermission: (): Promise<ConversationPermissionState> =>
    ipcRenderer.invoke(IPC.PERMISSIONS_GET_CONVERSATION),

  setConversationPermissionMode: (
    mode: PermissionMode | null
  ): Promise<ConversationPermissionState> =>
    ipcRenderer.invoke(IPC.PERMISSIONS_SET_CONVERSATION_MODE, { mode }),
} as const
