import path from 'node:path'
import { canonicalizeLocalPath, isUnder } from './protectedPathsNorm'
import {
  isDevPath,
  isUnsafeWorkspaceRoot,
  STRICT_HOME_READ_DENY_SUBPATHS,
  type ResolvedWorkspaceGit,
} from './sandboxPaths'

export function escapeSeatbeltString(value: string): string {
  const trimmed = value.length > 1 ? value.replace(/\/+$/, '') : value
  return trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function quoteSubpath(p: string): string {
  return `(subpath "${escapeSeatbeltString(p)}")`
}

export function quoteLiteral(p: string): string {
  return `(literal "${escapeSeatbeltString(p)}")`
}

export function canDenyCanonicalPath(p: string): boolean {
  return !isUnsafeWorkspaceRoot(p) && !isDevPath(p)
}

export interface MacosStrictHomeRulesResult {
  lines: string[]
  readReallows: Set<string>
  deniedPersonalDirs: string[]
}

/**
 * Emit personal-dir denies BEFORE re-allowing workspace/git/tmp, keeping secret and hardRoot
 * denies LAST so SBPL last-match keeps `.env`, SSH keys, and Coca data denied even inside `~/Documents`.
 */
export function buildMacosStrictHomeRules(params: {
  homes: readonly string[]
  canonicalWs: string
  canonicalTmp: string
  gitMeta: ResolvedWorkspaceGit
  extraWritableDirs?: readonly string[]
}): MacosStrictHomeRulesResult {
  const { homes, canonicalWs, canonicalTmp, gitMeta, extraWritableDirs } = params
  const lines: string[] = []
  const deniedPersonalDirs: string[] = []
  const personalPairs: Array<{ joined: string; canonical: string }> = []
  const personalSet = new Set<string>()
  for (const home of homes) {
    for (const rel of STRICT_HOME_READ_DENY_SUBPATHS) {
      const joined = path.join(home, rel)
      personalSet.add(quoteSubpath(joined))
      deniedPersonalDirs.push(joined)
      const canonical = canonicalizeLocalPath(joined)
      if (canDenyCanonicalPath(canonical)) {
        personalSet.add(quoteSubpath(canonical))
        deniedPersonalDirs.push(canonical)
        personalPairs.push({ joined, canonical })
      }
    }
  }
  if (personalSet.size > 0) {
    lines.push(`(deny file-read* ${[...personalSet].join(' ')})`)
  }
  const readReallows = new Set<string>([canonicalWs, canonicalTmp])
  for (const gitDir of gitMeta.gitDirs) {
    const canonicalGit = canonicalizeLocalPath(gitDir)
    if (
      !isUnsafeWorkspaceRoot(canonicalGit) &&
      !deniedPersonalDirs.some((d) => canonicalGit.toLowerCase() === d.toLowerCase())
    ) {
      readReallows.add(canonicalGit)
    }
  }
  for (const extra of extraWritableDirs ?? []) {
    const canonical = canonicalizeLocalPath(extra)
    if (!isUnsafeWorkspaceRoot(canonical)) readReallows.add(canonical)
  }
  // Allow lstat metadata strictly on literal ancestor dirs inside denied personal folders so
  // `realpathSync(process.cwd())` works inside ~/Documents/<repo> without exposing sibling files.
  const isInsideDenied = (p: string): boolean =>
    deniedPersonalDirs.some((denied) => p === denied || isUnder(p, denied))
  const metaAncestors = new Set<string>()
  const addAncestors = (start: string, includeSelf: boolean): void => {
    let cursor = includeSelf ? start : path.dirname(start)
    while (cursor && cursor !== path.dirname(cursor)) {
      if (isInsideDenied(cursor)) metaAncestors.add(cursor)
      cursor = path.dirname(cursor)
    }
  }
  for (const target of readReallows) addAncestors(target, false)
  for (const { joined, canonical } of personalPairs) {
    if (joined === canonical) continue
    if ([...readReallows].some((t) => t === canonical || isUnder(t, canonical))) {
      addAncestors(joined, true)
    }
  }
  if (metaAncestors.size > 0) {
    lines.push(`(allow file-read-metadata ${[...metaAncestors].map(quoteLiteral).join(' ')})`)
  }
  lines.push(`(allow file-read* ${[...readReallows].map(quoteSubpath).join(' ')})`)
  if (
    gitMeta.dotGitFile &&
    !isUnsafeWorkspaceRoot(gitMeta.dotGitFile) &&
    isUnder(canonicalWs, path.dirname(gitMeta.dotGitFile)) &&
    !isUnder(gitMeta.dotGitFile, canonicalWs)
  ) {
    lines.push(`(allow file-read* ${quoteLiteral(gitMeta.dotGitFile)})`)
  }
  // Monorepo subdirs need `file-read-data` on the literal git root so `getcwd()` works after git chdirs there;
  // never grant it when the git root is itself a top-level denied personal dir (e.g. `git init ~/Documents`).
  const repoRoot = gitMeta.dotGitFile
    ? path.dirname(gitMeta.dotGitFile)
    : gitMeta.gitDirs[0]
      ? path.dirname(gitMeta.gitDirs[0])
      : null
  if (
    repoRoot &&
    repoRoot !== canonicalWs &&
    isUnder(canonicalWs, repoRoot) &&
    !isUnsafeWorkspaceRoot(repoRoot) &&
    deniedPersonalDirs.some((d) => isUnder(repoRoot, d)) &&
    !deniedPersonalDirs.some((d) => repoRoot.toLowerCase() === d.toLowerCase())
  ) {
    lines.push(`(allow file-read-data ${quoteLiteral(repoRoot)})`)
  }
  return { lines, readReallows, deniedPersonalDirs }
}
