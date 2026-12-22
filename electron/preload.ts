import { contextBridge } from 'electron'
import type { McpCompleteSignInRequest, McpMutationResult, McpOAuthEvent } from '../src/lib/ipc'
import { api } from './preload/api'

/**
 * Narrow, typed preload bridge.
 * Renderer accesses ONLY what is explicitly exposed here.
 * No Node built-ins, no raw ipcRenderer, no electron imports in renderer.
 */
contextBridge.exposeInMainWorld('openpi', api)

export type OpenPiAPI = typeof api & {
  getMcpStdioConfirmInfo?: (input: { name: string }) => Promise<{
    name: string
    command: string
    cwd?: string
  } | null>
  completeMcpSignIn?: (payload: McpCompleteSignInRequest) => Promise<McpMutationResult>
  onMcpOAuthEvent?: (cb: (event: McpOAuthEvent) => void) => () => void
}
