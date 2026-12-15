import { parseWorkspaceLocation } from '../../../src/lib/workspaceLocation'
import { openEnvFileSearch, type EnvFileSearchHandle, type PiEnvFileResult } from './fileSearch'
import type { MultiHarnessEnvController } from './multiHarnessEnv'

/**
 * Per-workspace `pi-env@1.10.0` `openFileSearch` pool shared across local and remote SSH envs.
 */
export function createWorkspaceFileSearchPool(envController: MultiHarnessEnvController) {
  const fileSearches = new Map<string, Promise<EnvFileSearchHandle | null>>()

  return {
    async search(cwd: string, query: string, pageSize = 80): Promise<PiEnvFileResult[] | null> {
      let pending = fileSearches.get(cwd)
      if (!pending) {
        const loc = parseWorkspaceLocation(cwd)
        const opened = (async (): Promise<EnvFileSearchHandle | null> => {
          try {
            const env =
              loc.kind === 'remote'
                ? await envController.manager.envForRemote(loc.targetId, loc.remoteCwd)
                : envController.manager.envForLocal(loc.path)
            const root = loc.kind === 'remote' ? loc.remoteCwd : loc.path
            const handle = await openEnvFileSearch(env, root)
            if (!handle) fileSearches.delete(cwd)
            return handle
          } catch {
            fileSearches.delete(cwd)
            return null
          }
        })()
        fileSearches.set(cwd, opened)
        pending = opened
      }
      const handle = await pending
      if (!handle) return null
      const result = await handle.query(query, pageSize)
      if (result === null) {
        fileSearches.delete(cwd)
        await handle.close().catch(() => undefined)
      }
      return result
    },

    async closeAll(): Promise<void> {
      const handles = [...fileSearches.values()]
      fileSearches.clear()
      await Promise.allSettled(handles.map((p) => p.then((h) => h?.close()).catch(() => undefined)))
    },
  }
}
