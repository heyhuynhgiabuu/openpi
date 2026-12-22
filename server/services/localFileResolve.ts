import fs from 'node:fs'
import path from 'node:path'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { isPathInside } from '../../daemon/hostConfig'

export type LocalFileResolution =
  | { type: 'file'; filePath: string }
  | { type: 'error'; status: 400 | 403 | 404; message: string }

const fail = (status: 400 | 403 | 404, message: string): LocalFileResolution => ({
  type: 'error',
  status,
  message,
})

/** Read the requested path from `localfile:///?path=…`; null when the URL is malformed. */
function requestedPath(requestUrl: string): string | null {
  try {
    const value = new URL(requestUrl).searchParams.get('path')
    return value && !value.includes('\0') ? value : null
  } catch {
    return null
  }
}

/**
 * Resolve a `localfile:` request to a regular file inside the workspace. Relative paths resolve
 * against the workspace root; both the lexical and the realpath must stay inside it.
 */
export function resolveLocalFileRequest(
  requestUrl: string,
  cwd: string | null
): LocalFileResolution {
  if (!cwd || isRemoteWorkspaceKey(cwd)) return fail(404, 'No active workspace')
  const requested = requestedPath(requestUrl)
  if (requested === null) return fail(400, 'Malformed file URL')

  const workspaceRoot = path.resolve(cwd)
  const filePath = path.resolve(workspaceRoot, requested)
  if (!isPathInside(workspaceRoot, filePath)) return fail(403, 'File outside workspace')

  try {
    if (!fs.lstatSync(filePath).isFile()) return fail(404, 'Not a file')
    if (!isPathInside(fs.realpathSync(workspaceRoot), fs.realpathSync(filePath))) {
      return fail(403, 'File outside workspace')
    }
  } catch {
    return fail(404, 'File not found')
  }
  return { type: 'file', filePath }
}
