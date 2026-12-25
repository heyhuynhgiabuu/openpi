import fs from 'node:fs'

/**
 * Verifies that `dirPath` is a real, non-symlink directory owned by `expectedUid`
 * with no group/other write bits (and no group/other read/exec bits unless
 * `allowGroupRead` is true). Never modifies permissions.
 */
export function assertPrivateDir(
  dirPath: string,
  expectedUid: number | undefined,
  label: string,
  allowGroupRead: boolean
): void {
  const stat = fs.lstatSync(dirPath)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory (symlinks rejected): ${dirPath}`)
  }
  if (expectedUid !== undefined && stat.uid !== expectedUid) {
    throw new Error(`${label} must be owned by the current user: ${dirPath}`)
  }
  const mask = allowGroupRead ? 0o022 : 0o077
  if ((stat.mode & mask) !== 0) {
    const modeHint = allowGroupRead ? 'go-w (e.g. chmod 700)' : 'chmod 700'
    throw new Error(`${label} has unsafe permissions; run ${modeHint}: ${dirPath}`)
  }
}
