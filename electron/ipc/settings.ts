import { type IpcMain, shell } from 'electron'
import { z } from 'zod'
import type { PiSettings, SettingsResult } from '../../src/lib/ipc'
import { IPC, saveSettingsSchema } from '../../src/lib/ipc'
import type {
  saveSettings as persistSettings,
  getSettings as readSettings,
} from '../services/settingsHost'
import { createOpenPiSettingsStore } from '../services/settingsStore'

interface SettingsIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getCwd: () => string | null
  isWorkspaceTrusted?: (cwd: string) => boolean
  getSettings: typeof readSettings
  saveSettings: typeof persistSettings
}

const defaultProjectTrustSchema = z.enum(['ask', 'always', 'never'])

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
  const isTrusted = (cwd: string | null): boolean =>
    cwd ? (deps.isWorkspaceTrusted?.(cwd) ?? false) : false

  deps.ipcMain.handle(IPC.GET_SETTINGS, (): SettingsResult => {
    const cwd = deps.getCwd()
    return deps.getSettings(deps.getAgentDir(), cwd, isTrusted(cwd))
  })

  deps.ipcMain.handle(IPC.SAVE_SETTINGS, (_event, raw: unknown): void => {
    const { scope, settings } = saveSettingsSchema.parse(raw)
    const cwd = deps.getCwd()
    deps.saveSettings(scope, settings as PiSettings, deps.getAgentDir(), cwd, isTrusted(cwd))
  })

  deps.ipcMain.handle(
    IPC.GET_DEFAULT_PROJECT_TRUST,
    async (): Promise<'ask' | 'always' | 'never'> => {
      return createOpenPiSettingsStore({ agentDir: deps.getAgentDir() }).getDefaultProjectTrust()
    }
  )

  deps.ipcMain.handle(
    IPC.SET_DEFAULT_PROJECT_TRUST,
    async (_event, raw: unknown): Promise<void> => {
      const { defaultProjectTrust } = z
        .object({ defaultProjectTrust: defaultProjectTrustSchema })
        .parse(raw)
      createOpenPiSettingsStore({ agentDir: deps.getAgentDir() }).setDefaultProjectTrust(
        defaultProjectTrust
      )
    }
  )

  deps.ipcMain.handle(IPC.OPEN_EXTERNAL, (_event, url: unknown): void => {
    if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
      void shell.openExternal(url)
    }
  })
}
