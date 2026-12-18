import type { BrowserWindow, IpcMain } from 'electron'
import { getPrefSchema, IPC, setPrefSchema } from '../../src/lib/ipc'
import { SANDBOX_NETWORK_EGRESS_PREF_KEY } from '../../src/lib/policyPreferences'
import type { EgressProxyHandle } from '../services/egressProxy'

interface PreferencesIpcDeps {
  ipcMain: IpcMain
  getMainWindow?: () => BrowserWindow | null
  getEgressProxy?: () => EgressProxyHandle | null
  getPref: (key: string) => string | null
  setPref: (key: string, value: string) => void | Promise<void>
}

export function registerPreferencesIpc(deps: PreferencesIpcDeps): void {
  deps.ipcMain.handle(IPC.GET_PREF, (_event, raw: unknown): string | null => {
    const { key } = getPrefSchema.parse(raw)
    return deps.getPref(key)
  })

  deps.ipcMain.handle(IPC.SET_PREF, async (_event, raw: unknown): Promise<void> => {
    const { key, value } = setPrefSchema.parse(raw)
    await deps.setPref(key, value)
    if (key === SANDBOX_NETWORK_EGRESS_PREF_KEY) {
      if (value !== 'true')
        await deps
          .getEgressProxy?.()
          ?.stop()
          .catch(() => undefined)
      const win = deps.getMainWindow?.()
      if (win && !win.isDestroyed()) win.webContents.send(IPC.PERMISSIONS_CHANGED)
    }
  })
}
