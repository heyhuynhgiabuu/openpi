import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Path canonicalization and home-directory matching primitives for `protectedPaths.ts`.
 */

const HOME = os.homedir()
const REAL_HOME = (() => {
  try {
    return fs.realpathSync(HOME)
  } catch {
    return HOME
  }
})()

export function homeDir(...parts: string[]): string {
  return path.join(HOME, ...parts)
}

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'

export function normalizeForCompare(targetPath: string): string {
  return CASE_INSENSITIVE_FS ? targetPath.toLowerCase() : targetPath
}

/**
 * Canonicalize a local path via `realpathSync`, walking up to the nearest existing ancestor
 * when the leaf does not exist yet so symlinked directories cannot bypass policy checks.
 */
export function canonicalizeLocalPath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const missing: string[] = []
    let cursor = resolved
    for (;;) {
      const parent = path.dirname(cursor)
      if (parent === cursor) return resolved
      missing.unshift(path.basename(cursor))
      cursor = parent
      try {
        return path.join(fs.realpathSync(cursor), ...missing)
      } catch {
        continue
      }
    }
  }
}

export function isUnder(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(normalizeForCompare(parentDir), normalizeForCompare(targetPath))
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return false
  return !path.isAbsolute(rel)
}

export function isUnderHome(targetPath: string, ...parts: string[]): boolean {
  return (
    isUnder(targetPath, path.join(HOME, ...parts)) ||
    isUnder(targetPath, path.join(REAL_HOME, ...parts))
  )
}

export function isExact(targetPath: string, filePath: string): boolean {
  return normalizeForCompare(targetPath) === normalizeForCompare(filePath)
}

export function isExactHome(targetPath: string, ...parts: string[]): boolean {
  return (
    isExact(targetPath, path.join(HOME, ...parts)) ||
    isExact(targetPath, path.join(REAL_HOME, ...parts))
  )
}

const extraHardRoots = new Set<string>()

/** Register runtime-resolved hard-protected roots (e.g. Electron `userData` holding `openpi.sqlite`). */
export function registerHardProtectedRoots(roots: readonly string[]): void {
  for (const root of roots) {
    const trimmed = root.trim()
    if (!trimmed) continue
    extraHardRoots.add(path.resolve(trimmed))
    extraHardRoots.add(canonicalizeLocalPath(trimmed))
  }
}

export function clearHardProtectedRoots(): void {
  extraHardRoots.clear()
}

export function getHardProtectedRoots(): string[] {
  return [...extraHardRoots].sort()
}

export function isUnderExtraHardRoot(targetPath: string): boolean {
  for (const root of extraHardRoots) {
    if (isUnder(targetPath, root)) return true
  }
  return false
}
