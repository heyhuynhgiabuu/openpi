import path from 'node:path'

const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/

export function isWindowsRemotePath(p: string): boolean {
  return WINDOWS_ABSOLUTE.test(p)
}

/**
 * Only the drive letter is folded: names compare exactly, so a sibling that differs by case
 * (per-directory case sensitivity, or Unicode folds like U+212A) is never treated as inside.
 * Both sides come from the same host's realpath or share the typed root, so casing agrees.
 */
function windowsKey(p: string): string {
  return path.win32.resolve(p).replace(/^[a-z]:/, (drive) => drive.toUpperCase())
}

export function isWithinRemoteRoot(root: string, target: string): boolean {
  if (isWindowsRemotePath(root)) {
    if (!isWindowsRemotePath(target)) return false
    const resolvedRoot = windowsKey(root)
    const resolvedTarget = windowsKey(target)
    if (resolvedTarget === resolvedRoot) return true
    const rootPrefix = resolvedRoot.endsWith('\\') ? resolvedRoot : `${resolvedRoot}\\`
    return resolvedTarget.startsWith(rootPrefix)
  }
  const normRoot = path.posix.normalize(root).replace(/\/+$/, '') || '/'
  const normTarget = path.posix.normalize(target).replace(/\/+$/, '') || '/'
  if (normRoot === '/') return normTarget.startsWith('/')
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`)
}

export function resolveWithinRemoteRoot(root: string, relPath: string): string | null {
  if (relPath.includes('\0')) return null
  const resolved = isWindowsRemotePath(root)
    ? path.win32.resolve(root, relPath)
    : path.posix.resolve(root, relPath)
  return isWithinRemoteRoot(root, resolved) ? resolved : null
}

export function remoteRelative(root: string, target: string): string | null {
  if (isWindowsRemotePath(root)) {
    if (!isWithinRemoteRoot(root, target)) return null
    const rel = path.win32.relative(path.win32.resolve(root), path.win32.resolve(target))
    return rel === '' ? '' : rel.replace(/\\/g, '/')
  }
  const normRoot = path.posix.normalize(root).replace(/\/+$/, '') || '/'
  const normTarget = path.posix.normalize(target).replace(/\/+$/, '') || '/'
  if (normTarget === normRoot) return ''
  if (!isWithinRemoteRoot(normRoot, normTarget)) return null
  return path.posix.relative(normRoot, normTarget)
}
