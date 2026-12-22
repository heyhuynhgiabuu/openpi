import fs from 'node:fs'
import path from 'node:path'
import { canonicalizeLocalPath, isUnder } from './protectedPathsNorm'
import {
  isDevPath,
  isEnvSecretFileName,
  isSafeEnvFileName,
  isSshPrivateKeyFileName,
  isUnsafeWorkspaceRoot,
  resolveWorkspaceGitMetadata,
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
          const strictlyInsideWs = (p: string) => p !== canonicalWs && isUnder(p, canonicalWs)
          if (target?.kind === 'dir' && strictlyInsideWs(target.canonical)) {
            nestedGitDirs.add(target.canonical)
          } else if (target?.kind === 'file' && strictlyInsideWs(target.canonical)) {
            nestedGitFiles.add(target.canonical)
            for (const dir of resolveWorkspaceGitMetadata(current.dir).gitDirs) {
              const dirTarget = resolveMaskableTarget(dir)
              if (dirTarget?.kind === 'dir' && strictlyInsideWs(dirTarget.canonical)) {
                nestedGitDirs.add(dirTarget.canonical)
              }
            }
          }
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

export function hasDistinctVarTmp(): boolean {
  try {
    const lstat = fs.lstatSync('/var/tmp')
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) return false
    return fs.realpathSync('/var/tmp') !== fs.realpathSync('/tmp')
  } catch {
    return false
  }
}

export interface SafeRoGitBindContext {
  canonicalWs: string
  ephemeralTmpRoots: readonly string[]
  preBindRuntimeDirs: readonly string[]
}

function hasGitMetadataMarker(dir: string): boolean {
  try {
    if (!fs.statSync(path.join(dir, 'HEAD')).isFile()) return false
    const hasObjects =
      fs.existsSync(path.join(dir, 'objects')) &&
      fs.statSync(path.join(dir, 'objects')).isDirectory()
    const hasCommon =
      fs.existsSync(path.join(dir, 'commondir')) &&
      fs.statSync(path.join(dir, 'commondir')).isFile()
    return hasObjects || hasCommon
  } catch {
    return false
  }
}

/**
 * Prevent hostile `.git` pointer files or symlinks from using Phase 3 `--ro-bind` to
 * re-expose Phase 1 virtual/ephemeral mounts (`/proc`, `/tmp`, `/var/tmp`, `preBind` runtime dirs).
 */
export function isSafeRoGitBindTarget(
  candidate: string,
  kind: 'dir' | 'file',
  ctx: SafeRoGitBindContext
): boolean {
  if (candidate === '/proc' || isUnder(candidate, '/proc')) return false
  if (kind === 'file' && !isUnder(candidate, ctx.canonicalWs)) return false
  for (const root of [...ctx.ephemeralTmpRoots, ...ctx.preBindRuntimeDirs]) {
    if (candidate === root || isUnder(root, candidate)) return false
  }
  for (const pre of ctx.preBindRuntimeDirs) {
    if (isUnder(candidate, pre) && !isUnder(candidate, ctx.canonicalWs)) return false
  }
  for (const tmpRoot of ctx.ephemeralTmpRoots) {
    if (!isUnder(candidate, tmpRoot)) continue
    if (isUnder(candidate, ctx.canonicalWs)) return true
    if (!hasGitMetadataMarker(candidate)) return false
  }
  return true
}

export function partitionRuntimeSocketDirs(
  uid: number | null,
  xdgRuntimeDir: string | null,
  protectedAnchors: readonly string[]
) {
  const candidates: string[] = []
  if (uid !== null && Number.isInteger(uid) && uid >= 0) {
    candidates.push(`/run/user/${uid}`)
  }
  if (xdgRuntimeDir?.trim()) candidates.push(xdgRuntimeDir.trim())

  const preBind: string[] = []
  const postBind: string[] = []
  for (const raw of candidates) {
    const target = resolveMaskableTarget(raw)
    if (target?.kind !== 'dir') continue
    if (target.canonical === '/tmp' || target.canonical === '/var/tmp') continue
    const hasAnchorAtTarget = protectedAnchors.some((anchor) => anchor === target.canonical)
    const hasAnchorUnderTarget = protectedAnchors.some((anchor) =>
      isUnder(anchor, target.canonical)
    )
    const hasAnchorAboveTarget = protectedAnchors.some((anchor) =>
      isUnder(target.canonical, anchor)
    )
    if (hasAnchorAtTarget || (hasAnchorUnderTarget && hasAnchorAboveTarget)) {
      throw new Error('Refusing to build Linux bwrap sandbox on runtime socket directory')
    }
    if (hasAnchorUnderTarget) preBind.push(target.canonical)
    else postBind.push(target.canonical)
  }
  return { preBind: collapseCoveredDirs(preBind), postBind: collapseCoveredDirs(postBind) }
}

export function isCoveredByAnyDir(target: string, dirs: readonly string[]): boolean {
  const canonical = canonicalizeLocalPath(target)
  return dirs.some((dir) => canonical === dir || isUnder(canonical, dir))
}
