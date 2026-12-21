import fs from 'node:fs'
import path from 'node:path'
import { isRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function resolveCanonicalDirOrFallback(dirPath: string): string {
  const absolute = path.resolve(dirPath)
  try {
    return fs.realpathSync.native(absolute)
  } catch {
    return absolute
  }
}

function isSameOrInside(parentDir: string, candidate: string): boolean {
  const rel = path.relative(parentDir, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Validates and canonicalizes a local workspace directory for `openpi-daemon`.
 * Rejects control characters, remote `ssh:` keys, non-directories, filesystem root,
 * and paths equal to or inside `dataDir`.
 */
export function validateLocalWorkspacePath(rawPath: string, dataDir: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed || hasControlChar(trimmed)) {
    throw new Error('Workspace path must be a non-empty path without control characters')
  }
  if (isRemoteWorkspaceKey(trimmed)) {
    throw new Error(
      'Remote ssh: workspace keys are not supported for headless conversation creation'
    )
  }
  const absolute = path.resolve(trimmed)
  let canonical: string
  try {
    canonical = fs.realpathSync.native(absolute)
  } catch {
    throw new Error(`Workspace path does not exist: ${trimmed}`)
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(canonical)
  } catch {
    throw new Error(`Workspace path cannot be accessed: ${trimmed}`)
  }
  if (!stat.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${trimmed}`)
  }
  if (path.parse(canonical).root === canonical) {
    throw new Error('Refusing to register filesystem root as a workspace')
  }
  const canonicalDataDir = resolveCanonicalDirOrFallback(dataDir)
  if (isSameOrInside(canonicalDataDir, canonical)) {
    throw new Error('Refusing to register a workspace inside OPENPI_DATA_DIR')
  }
  return canonical
}
