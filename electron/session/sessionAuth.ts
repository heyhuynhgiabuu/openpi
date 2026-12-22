/**
 * sessionAuth.ts — path authorization for session IPC handlers.
 *
 * Structural deps so ipc.ts, inspectionIpc.ts, and sessionOpsIpc.ts share one
 * implementation. Deny-only: every failure throws; no caller may turn an
 * authorization error into an allowance.
 */
import path from 'node:path'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { SessionIndexStore } from './sessionIndex'
import { parseDurableSessionPath } from './durablePath'
import { resolveAuthorizedFile } from './sessionPath'

export interface SessionState {
  cwd: string
  sessionFile: string | null
  sessionId: string | null
  runtime?: 'sdk' | 'durable'
  rootCwd?: string | null
  worktreeBranch?: string | null
}

export interface SessionAuthDeps {
  getAgentDir: () => string
  getSessionState: () => SessionState | null
  getSessionIndex: () => SessionIndexStore | null
  activeWorkspacePath: () => string | null
}

export async function authorizedWorkspacePath(
  deps: SessionAuthDeps,
  submittedCwd: string
): Promise<string> {
  if (isRemoteWorkspaceKey(submittedCwd)) {
    const active = deps.activeWorkspacePath()
    if (active === submittedCwd) return active
    const workspaces = (await deps.getSessionIndex()?.listWorkspaces()) ?? []
    const known = workspaces.find((workspace) => workspace.path === submittedCwd)
    if (known) return known.path
    throw new Error('Unknown workspace')
  }
  const candidate = path.resolve(submittedCwd)
  const active = deps.activeWorkspacePath()
  if (active && !isRemoteWorkspaceKey(active) && path.resolve(active) === candidate) return active
  const workspaces = (await deps.getSessionIndex()?.listWorkspaces()) ?? []
  const known = workspaces.find(
    (workspace) =>
      !isRemoteWorkspaceKey(workspace.path) && path.resolve(workspace.path) === candidate
  )
  if (known) return known.path
  throw new Error('Unknown workspace')
}

export function authorizedSessionPath(deps: SessionAuthDeps, submittedPath: string): string {
  if (parseDurableSessionPath(submittedPath) !== null) {
    if (!deps.getSessionIndex()?.isAuthorizedDurableSession(submittedPath)) {
      throw new Error(`Unauthorized or unknown durable session: ${submittedPath}`)
    }
    return submittedPath
  }
  const workspaceRoots = [deps.getSessionState()?.cwd, deps.activeWorkspacePath()]
    .filter((root): root is string => typeof root === 'string' && !isRemoteWorkspaceKey(root))
    .map((root) => ({ anchor: root, root: path.join(root, '.pi', 'artifacts') }))
  const agentDir = deps.getAgentDir()
  return resolveAuthorizedFile(
    submittedPath,
    [{ anchor: agentDir, root: path.join(agentDir, 'sessions') }, ...workspaceRoots],
    ['.jsonl']
  )
}

/**
 * Like authorizedSessionPath, but returns null while Pi has not flushed the
 * session's JSONL yet: the file appears only when the first assistant message
 * is appended, so a brand-new session has a valid path with no file. Every
 * other authorization failure still throws.
 */
export function authorizedSessionPathIfPresent(
  deps: SessionAuthDeps,
  submittedPath: string
): string | null {
  try {
    return authorizedSessionPath(deps, submittedPath)
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return null
    }
    throw error
  }
}
