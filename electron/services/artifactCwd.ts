/**
 * Folder whose `.pi/artifacts` the artifact watcher reads: the session's cwd
 * (the worktree, when there is one), because that is where the agent writes.
 * Remote workspaces have no local folder to watch.
 */
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { resolveActiveCwd } from '../session/sessionHost'

export function artifactWorkspacePath(): string | null {
  const cwd = resolveActiveCwd()
  return cwd && !isRemoteWorkspaceKey(cwd) ? cwd : null
}
