import fs from 'node:fs'
import path from 'node:path'
import { canonicalizeLocalPath, isUnder } from './protectedPathsNorm'
import {
  isDevPath,
  isEnvSecretFileName,
  isSafeEnvFileName,
  isSshPrivateKeyFileName,
  isUnsafeWorkspaceRoot,
} from './sandboxPaths'

export const DEFAULT_SCAN_MAX_DEPTH = 4
export const DEFAULT_SCAN_MAX_ENTRIES = 2000

const SKIP_DIRS: ReadonlySet<string> = new Set(['node_modules'])

export interface MaskableTarget {
  kind: 'dir' | 'file'
  canonical: string
}

/**
 * Resolve an existing filesystem entry to its canonical target safe for `bwrap` masking.
 * Returns `null` for missing entries, dangling symlinks, `/dev/*` targets (preventing
 * `~/.bash_history -> /dev/null` from remounting `/dev/null` read-only), unsafe roots,
 * and symlinks targeting safe `.env` templates.
 */
export function resolveMaskableTarget(rawPath: string): MaskableTarget | null {
  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(rawPath)
  } catch {
    return null
  }
  let stat: fs.Stats
  let canonical: string
  try {
    stat = fs.statSync(rawPath)
    canonical = fs.realpathSync(rawPath)
  } catch {
    return null
  }
  if (isUnsafeWorkspaceRoot(canonical) || isDevPath(canonical)) return null
  if (lstat.isSymbolicLink() && isSafeEnvFileName(path.basename(canonical))) return null
  if (stat.isDirectory()) return { kind: 'dir', canonical }
  if (stat.isFile() || stat.isSocket() || stat.isFIFO()) {
    return { kind: 'file', canonical }
  }
  return null
}

export interface WorkspaceLinuxScanResult {
  secretDirs: string[]
  secretFiles: string[]
  nestedGitDirs: string[]
  nestedGitFiles: string[]
}

export interface WorkspaceLinuxScanOptions {
  maxDepth?: number
  maxEntries?: number
}

/**
 * Bounded BFS walk of `canonicalWs` collecting existing `.env*` secrets, SSH private keys,
 * and nested `.git` directories/pointer files. Uses BFS so shallow root/package `.env` files
 * are always discovered before deep build trees exhaust `maxEntries`.
 */
export function scanWorkspaceLinuxSecrets(
  canonicalWs: string,
  options: WorkspaceLinuxScanOptions = {}
): WorkspaceLinuxScanResult {
  const maxDepth = options.maxDepth ?? DEFAULT_SCAN_MAX_DEPTH
  const maxEntries = options.maxEntries ?? DEFAULT_SCAN_MAX_ENTRIES
  const secretDirs = new Set<string>()
  const secretFiles = new Set<string>()
  const nestedGitDirs = new Set<string>()
  const nestedGitFiles = new Set<string>()

  const queue: Array<{ dir: string; depth: number }> = [{ dir: canonicalWs, depth: 0 }]
  let visited = 0

  while (queue.length > 0 && visited < maxEntries) {
    const current = queue.shift()
    if (!current) break
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (visited >= maxEntries) break
      visited += 1
      const name = entry.name
      const fullPath = path.join(current.dir, name)

      if (name === '.git') {
        if (current.depth > 0) {
          const target = resolveMaskableTarget(fullPath)
          if (target?.kind === 'dir') nestedGitDirs.add(target.canonical)
          else if (target?.kind === 'file') nestedGitFiles.add(target.canonical)
        }
        continue
      }

      if (isEnvSecretFileName(name) || isSshPrivateKeyFileName(name)) {
        const target = resolveMaskableTarget(fullPath)
        if (target?.kind === 'dir') secretDirs.add(target.canonical)
        else if (target?.kind === 'file') secretFiles.add(target.canonical)
        continue
      }

      if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIP_DIRS.has(name)) {
        if (current.depth < maxDepth) {
          queue.push({ dir: fullPath, depth: current.depth + 1 })
        }
      }
    }
  }

  return {
    secretDirs: [...secretDirs],
    secretFiles: [...secretFiles],
    nestedGitDirs: [...nestedGitDirs],
    nestedGitFiles: [...nestedGitFiles],
  }
}

export function sortShallowest(paths: Iterable<string>): string[] {
  return [...new Set(paths)].sort((a, b) => {
    const depthDiff = a.split(/[\\/]/).length - b.split(/[\\/]/).length
    return depthDiff !== 0 ? depthDiff : a.localeCompare(b)
  })
}

export function collapseCoveredDirs(paths: Iterable<string>): string[] {
  const kept: string[] = []
  for (const candidate of sortShallowest(paths)) {
    if (kept.some((parent) => candidate === parent || isUnder(candidate, parent))) continue
    kept.push(candidate)
  }
  return kept
}

export function isCoveredByAnyDir(target: string, dirs: readonly string[]): boolean {
  const canonical = canonicalizeLocalPath(target)
  return dirs.some((dir) => canonical === dir || isUnder(canonical, dir))
}
