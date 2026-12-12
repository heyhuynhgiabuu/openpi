/**
 * Canonical workspace location contract shared across Electron Main, SQLite, and Renderer.
 *
 * Local workspaces are stored as canonical filesystem paths.
 * Remote SSH workspaces are stored as `ssh://<encodedTargetId>/<encodedRemoteCwd>` so:
 * - two SSH hosts with `/app` never collide in `workspaces` or `bashRunners`,
 * - remote keys never collide with local filesystem paths, and
 * - `path.resolve()` / `fs.realpathSync()` is never invoked on remote workspace keys.
 */

export type WorkspaceLocation =
  | { kind: 'local'; path: string }
  | { kind: 'remote'; key: string; targetId: string; remoteCwd: string }

const SSH_PREFIX = 'ssh://'

export function isRemoteWorkspaceKey(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(SSH_PREFIX)
}

export function formatRemoteWorkspaceKey(targetId: string, remoteCwd: string): string {
  const cleanTarget = targetId.trim()
  const cleanCwd = remoteCwd.trim()
  if (!cleanTarget) throw new Error('Remote workspace requires a non-empty targetId')
  if (!cleanCwd) throw new Error('Remote workspace requires a non-empty remoteCwd')
  return `${SSH_PREFIX}${encodeURIComponent(cleanTarget)}/${encodeURIComponent(cleanCwd)}`
}

export function parseWorkspaceLocation(value: string): WorkspaceLocation {
  if (!value.startsWith(SSH_PREFIX)) {
    return { kind: 'local', path: value }
  }
  const rest = value.slice(SSH_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash === rest.length - 1) {
    throw new Error(`Invalid remote workspace key: ${value}`)
  }
  const targetId = decodeURIComponent(rest.slice(0, slash))
  const remoteCwd = decodeURIComponent(rest.slice(slash + 1))
  if (!targetId || !remoteCwd) {
    throw new Error(`Invalid remote workspace key: ${value}`)
  }
  return { kind: 'remote', key: value, targetId, remoteCwd }
}

export function remoteBasename(remoteCwd: string): string {
  const normalized = remoteCwd.replace(/[\\/]+$/, '')
  if (!normalized) return remoteCwd
  const lastSlash = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized
}

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/

/** Last segment of a local path. A backslash separates only in Windows paths; on POSIX it is part of a name. */
export function localBasename(localPath: string): string {
  if (WINDOWS_PATH.test(localPath)) return remoteBasename(localPath)
  const normalized = localPath.replace(/\/+$/, '')
  return normalized.slice(normalized.lastIndexOf('/') + 1) || localPath
}

export function displayNameForWorkspaceLocation(value: string, targetLabel?: string): string {
  if (!isRemoteWorkspaceKey(value)) {
    const base = localBasename(value)
    return base || value
  }
  try {
    const parsed = parseWorkspaceLocation(value)
    if (parsed.kind === 'remote') {
      const folder = remoteBasename(parsed.remoteCwd)
      return targetLabel ? `${targetLabel}:${folder}` : folder
    }
  } catch {
    // fall back to raw value if malformed
  }
  return value
}
