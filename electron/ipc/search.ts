import fs from 'node:fs'
import path from 'node:path'
import type { IpcMain } from 'electron'
import type { FffFileResult, FffGrepMatch } from '../../src/lib/ipc'
import { fffFileSearchRequestSchema, fffGrepRequestSchema, IPC } from '../../src/lib/ipc'
import { searchLocalWorkspaceFiles } from '../services/localFileSearch'
import { grepLocalWorkspace, type WorkspaceGrepOpts } from '../services/workspaceGrep'
import type { DurableMainHost } from '../session/durableMainHost'

interface SearchIpcDeps {
  ipcMain: IpcMain
  getCwd: () => string | null
  getWorkspaceKey?: () => string | null
  getDurableMainHost?: () => DurableMainHost | null
  searchLocalFiles?: (cwd: string, query: string, pageSize?: number) => Promise<FffFileResult[]>
  grepLocalFiles?: (cwd: string, query: string, opts?: WorkspaceGrepOpts) => Promise<FffGrepMatch[]>
}

function resolveLocalDirectory(cwd: string | null): string | null {
  if (!cwd || !path.isAbsolute(cwd)) return null
  try {
    return fs.statSync(cwd).isDirectory() ? path.resolve(cwd) : null
  } catch {
    return null
  }
}

export function registerSearchIpc(deps: SearchIpcDeps): void {
  const searchLocalFiles = deps.searchLocalFiles ?? searchLocalWorkspaceFiles
  const grepLocalFiles = deps.grepLocalFiles ?? grepLocalWorkspace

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
    if (!deps.grepLocalFiles) {
      const resolved = resolveLocalDirectory(cwd)
      if (!resolved) return []
      return grepLocalFiles(resolved, query, { mode, smartCase, maxMatchesPerFile, timeBudgetMs })
    }
    return grepLocalFiles(cwd, query, { mode, smartCase, maxMatchesPerFile, timeBudgetMs })
  })
}
