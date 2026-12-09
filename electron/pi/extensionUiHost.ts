import type { IpcMain } from 'electron'
import {
  resolveExtensionUiResponseSchema,
  type ExtensionUiResponse,
} from '../../src/lib/extensionUiTypes'
import { IPC } from '../../src/lib/ipc'
import { getDurableMainHost } from '../session/sessionHost'

export function registerExtensionUiHandlers(
  ipcMain: IpcMain,
  onRendererResponse?: (response: ExtensionUiResponse) => 'relay' | 'drop'
): void {
  ipcMain.handle(IPC.RESOLVE_EXTENSION_UI, (_event, raw: unknown): void => {
    const response = resolveExtensionUiResponseSchema.parse(raw)
    // A bridged prompt the remote already answered must not reach the
    // runtime twice: first settle wins, the stale desktop answer is dropped.
    if (onRendererResponse?.(response) === 'drop') return
    getDurableMainHost()?.resolveExtensionUi(response)
  })
}
