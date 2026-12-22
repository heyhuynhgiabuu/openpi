import type { FffFileResult } from '../../src/lib/ipc'
import { closeLocalPiEnvFileSearch, searchLocalPiEnvFiles } from '../pi/durable/fileSearch'
import { fallbackFileSearch } from './fffFallback'

/**
 * Local workspace file search using `pi-env@1.10.0` `openFileSearch` with pure-Node fallback.
 * Never loads `@ff-labs/fff-node` or spawns a duplicate native FS watcher.
 */
export async function searchLocalWorkspaceFiles(
  cwd: string,
  query: string,
  pageSize = 80
): Promise<FffFileResult[]> {
  try {
    const piEnvItems = await searchLocalPiEnvFiles(cwd, query, pageSize)
    if (piEnvItems !== null) return piEnvItems
  } catch (error) {
    console.warn('[localFileSearch] pi-env openFileSearch error:', error)
  }
  return fallbackFileSearch(cwd, query, pageSize)
}

export function closeLocalWorkspaceFileSearch(closeConnection = false): Promise<void> {
  return closeLocalPiEnvFileSearch(closeConnection)
}
