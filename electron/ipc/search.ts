import type { IpcMain } from 'electron'
import type { FffFileResult, FffGrepMatch } from '../../src/lib/ipc'
import { fffFileSearchRequestSchema, fffGrepRequestSchema, IPC } from '../../src/lib/ipc'
import type * as FffHost from '../services/fffHost'
import { searchLocalWorkspaceFiles } from '../services/localFileSearch'
import type { DurableMainHost } from '../session/durableMainHost'

interface SearchIpcDeps {
  ipcMain: IpcMain
  getCwd: () => string | null
  getWorkspaceKey?: () => string | null
  getDurableMainHost?: () => DurableMainHost | null
  ensureFffInitialized: (cwd: string) => Promise<typeof FffHost | null>
  searchLocalFiles?: (cwd: string, query: string, pageSize?: number) => Promise<FffFileResult[]>
}

export function registerSearchIpc(deps: SearchIpcDeps): void {
  const searchLocalFiles = deps.searchLocalFiles ?? searchLocalWorkspaceFiles

  deps.ipcMain.handle(
    IPC.FFF_FILE_SEARCH,
    async (_event, raw: unknown): Promise<FffFileResult[]> => {
      const { query, pageSize } = fffFileSearchRequestSchema.parse(raw)
      const workspaceKey = deps.getWorkspaceKey?.() ?? deps.getCwd()
      if (!workspaceKey) return []
      // Prefer the shared pi-env execution env (works identically for local & ssh:// workspaces).
      const durableHost = deps.getDurableMainHost?.()
      if (durableHost) {
        const piEnvResults = await durableHost
          .searchWorkspaceFiles(workspaceKey, query, pageSize)
          .catch(() => null)
        if (piEnvResults !== null) return piEnvResults
      }
      const cwd = deps.getCwd()
      if (!cwd) return []
      return searchLocalFiles(cwd, query, pageSize)
    }
  )

  deps.ipcMain.handle(IPC.FFF_GREP, async (_event, raw: unknown): Promise<FffGrepMatch[]> => {
    const { query, mode, smartCase, maxMatchesPerFile, timeBudgetMs } =
      fffGrepRequestSchema.parse(raw)
    const cwd = deps.getCwd()
    if (!cwd) return []
    const host = await deps.ensureFffInitialized(cwd)
    if (!host) return []
    return host.fffGrep(query, { mode, smartCase, maxMatchesPerFile, timeBudgetMs })
  })
}
