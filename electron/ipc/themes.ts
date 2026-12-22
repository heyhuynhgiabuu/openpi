import type { IpcMain } from 'electron'
import { z } from 'zod'
import { readThemeColorsFromRoots, readThemeTokensFromRoots } from '../../daemon/rpc/themeReader'
import { IPC } from '../../src/lib/ipc'

const themePathSchema = z.string().min(1)

export interface ThemeIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getCwd: () => string | null
}

export function registerThemeIpc(deps: ThemeIpcDeps): void {
  deps.ipcMain.handle(IPC.READ_THEME_COLORS, (_event, rawPath: unknown) => {
    const parsed = themePathSchema.safeParse(rawPath)
    if (!parsed.success) return null
    return readThemeColorsFromRoots(parsed.data, deps.getAgentDir(), deps.getCwd())
  })

  deps.ipcMain.handle(IPC.READ_THEME_TOKENS, (_event, rawPath: unknown) => {
    const parsed = themePathSchema.safeParse(rawPath)
    if (!parsed.success) return null
    return readThemeTokensFromRoots(parsed.data, deps.getAgentDir(), deps.getCwd())
  })
}
