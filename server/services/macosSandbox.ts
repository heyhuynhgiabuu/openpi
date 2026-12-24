import path from 'node:path'
import type { SandboxStatus } from '../../src/lib/permissionTypes'
import { buildMacosNetworkSandboxRules } from './macosSandboxNetwork'
import { canonicalizeLocalPath, getHardProtectedRoots, isUnder } from './protectedPathsNorm'
import {
  ensureSandboxTmpDir,
  HOME_SECRET_LITERALS,
  HOME_SECRET_SUBPATHS,
  isDevPath,
  isUnsafeWorkspaceRoot,
  resolveWorkspaceGitDirs,
  resolveWorkspaceGitMetadata,
  SAFE_ENV_TEMPLATE_SUFFIXES,
  SSH_PRIVATE_KEY_NAMES,
  STRICT_HOME_READ_DENY_SUBPATHS,
  uniqueHomes,
} from './sandboxPaths'
export {
  probeMacosSandbox,
  resetMacosSandboxProbeForTests,
  warmMacosSandbox,
  type ProbeMacosSandboxOptions,
} from './macosSandboxProbe'
export { ensureSandboxTmpDir, isUnsafeWorkspaceRoot, resolveWorkspaceGitDirs }

export type { SandboxStatus }

export const MACOS_SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec'

export interface MacosSeatbeltProfileOptions {
  workspacePath: string
  sandboxTmpDir: string
  homeDir?: string
  hardProtectedRoots?: readonly string[]
  gitDirs?: readonly string[]
  extraWritableDirs?: readonly string[]
  /** When true (Orchestrator plan phase), deny workspace writes while keeping temp writable. */
  readOnlyWorkspace?: boolean
  /** When set (Phase 2C), lock Seatbelt network access to `127.0.0.1:<port>` TCPv4 + temp Unix sockets. */
  networkProxyPort?: number
  /** Opt-in (`policy.sandbox_strict_home_reads`): deny personal-folder reads while preserving workspace/git/tmp. */
  strictHomeReads?: boolean
}

export function escapeSeatbeltString(value: string): string {
  const trimmed = value.length > 1 ? value.replace(/\/+$/, '') : value
  return trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/**
 * Seatbelt's kernel regex engine is case-sensitive on case-insensitive APFS and does not support
 * `(?i)` or `(?:...)`, so ASCII literals are expanded into explicit `[aA]` classes.
 */
export function asciiCaseInsensitiveRegex(literal: string): string {
  let out = ''
  for (const ch of literal) {
    if (/[a-zA-Z]/.test(ch)) {
      out += `[${ch.toLowerCase()}${ch.toUpperCase()}]`
    } else if (/[.^$*+?()[\]{}|\\]/.test(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return out
}

function quoteSubpath(p: string): string {
  return `(subpath "${escapeSeatbeltString(p)}")`
}

function quoteLiteral(p: string): string {
  return `(literal "${escapeSeatbeltString(p)}")`
}

export function buildMacosSeatbeltProfile(options: MacosSeatbeltProfileOptions): string {
  if (!options.workspacePath.trim()) {
    throw new Error('Refusing to build macOS sandbox profile for empty or root workspace')
  }
  const canonicalWs = canonicalizeLocalPath(options.workspacePath)
  if (isUnsafeWorkspaceRoot(canonicalWs)) {
    throw new Error('Refusing to build macOS sandbox profile for empty or root workspace')
  }
  if (!options.sandboxTmpDir.trim()) {
    throw new Error('Refusing to build macOS sandbox profile for unsafe temp directory')
  }
  const canonicalTmp = canonicalizeLocalPath(options.sandboxTmpDir)
  if (isUnsafeWorkspaceRoot(canonicalTmp)) {
    throw new Error('Refusing to build macOS sandbox profile for unsafe temp directory')
  }

  const writableSubpaths = new Set<string>([
    ...(options.readOnlyWorkspace === true ? [] : [canonicalWs]),
    canonicalTmp,
    '/private/tmp',
    '/private/var/tmp',
  ])
  for (const extra of options.extraWritableDirs ?? []) {
    const canonical = canonicalizeLocalPath(extra)
    if (!isUnsafeWorkspaceRoot(canonical)) writableSubpaths.add(canonical)
  }

  const ciEnv = asciiCaseInsensitiveRegex('.env')
  const ciGit = asciiCaseInsensitiveRegex('.git')
  const safeEnvSuffix = SAFE_ENV_TEMPLATE_SUFFIXES.map(asciiCaseInsensitiveRegex).join('|')

  const gitMeta =
    options.gitDirs !== undefined
      ? { gitDirs: [...options.gitDirs], dotGitFile: null }
      : resolveWorkspaceGitMetadata(canonicalWs)
  const gitDirs = gitMeta.gitDirs
  const homes = uniqueHomes(options.homeDir)
  const hardRoots = (options.hardProtectedRoots ?? getHardProtectedRoots())
    .map((r) => canonicalizeLocalPath(r))
    .filter((r) => !isUnsafeWorkspaceRoot(r))

  const writableExprs = [...writableSubpaths].map(quoteSubpath).join(' ')
  const safeEnvWriteRoots =
    options.readOnlyWorkspace === true
      ? quoteSubpath(canonicalTmp)
      : `${quoteSubpath(canonicalWs)} ${quoteSubpath(canonicalTmp)}`
  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    '(deny file-write* file-link file-clone (subpath "/"))',
    `(allow file-write* ${writableExprs} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/dtracehelper") (literal "/dev/ptmx") (subpath "/dev/fd") (literal "/dev/tty") (regex #"^/dev/ttys"))`,
    `(allow file-link file-clone ${writableExprs})`,
  ]
  if (options.readOnlyWorkspace === true) {
    lines.push(`(deny file-write* file-link file-clone ${quoteSubpath(canonicalWs)})`)
    if (isUnder(canonicalTmp, canonicalWs)) {
      lines.push(`(allow file-write* file-link file-clone ${quoteSubpath(canonicalTmp)})`)
    }
  }
  const canDenyCanonical = (p: string): boolean => !isUnsafeWorkspaceRoot(p) && !isDevPath(p)
  let strictReadReallows: Set<string> | null = null
  if (options.strictHomeReads === true) {
    // Emit personal-dir denies BEFORE re-allowing workspace/git/tmp, and keep secret/hardRoot
    // denies LAST so SBPL last-match keeps .env, SSH keys, and Coca data denied even inside ~/Documents.
    const deniedPersonalDirs: string[] = []
    const personalPairs: Array<{ joined: string; canonical: string }> = []
    const personalSet = new Set<string>()
    for (const home of homes) {
      for (const rel of STRICT_HOME_READ_DENY_SUBPATHS) {
        const joined = path.join(home, rel)
        personalSet.add(quoteSubpath(joined))
        deniedPersonalDirs.push(joined)
        const canonical = canonicalizeLocalPath(joined)
        if (canDenyCanonical(canonical)) {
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
    for (const gitDir of gitDirs) {
      const canonicalGit = canonicalizeLocalPath(gitDir)
      if (
        !isUnsafeWorkspaceRoot(canonicalGit) &&
        !deniedPersonalDirs.some((d) => canonicalGit.toLowerCase() === d.toLowerCase())
      ) {
        readReallows.add(canonicalGit)
      }
    }
    for (const extra of options.extraWritableDirs ?? []) {
      const canonical = canonicalizeLocalPath(extra)
      if (!isUnsafeWorkspaceRoot(canonical)) readReallows.add(canonical)
    }
    strictReadReallows = readReallows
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
  }
  const safeEnvReadRule = strictReadReallows
    ? `(allow file-read* (require-all (require-any ${[...strictReadReallows].map(quoteSubpath).join(' ')}) (regex #"/${ciEnv}\\.(${safeEnvSuffix})$")))`
    : `(allow file-read* (regex #"/${ciEnv}\\.(${safeEnvSuffix})$"))`
  lines.push(
    `(deny file-read* file-write* file-link file-clone (regex #"/${ciEnv}($|\\.|/)"))`,
    safeEnvReadRule,
    `(allow file-write* (require-all (require-any ${safeEnvWriteRoots}) (regex #"/${ciEnv}\\.(${safeEnvSuffix})$")))`,
    `(deny file-write* file-link file-clone (regex #"/${ciGit}(/|$)"))`
  )

  for (const gitDir of gitDirs) {
    const canonicalGit = canonicalizeLocalPath(gitDir)
    if (!isUnsafeWorkspaceRoot(canonicalGit)) {
      lines.push(`(deny file-write* file-link file-clone ${quoteSubpath(canonicalGit)})`)
    }
  }

  for (const keyName of SSH_PRIVATE_KEY_NAMES) {
    lines.push(
      `(deny file-read* file-write* file-link file-clone (regex #"/${asciiCaseInsensitiveRegex(keyName)}$"))`
    )
  }

  const homeSubpathSet = new Set<string>()
  const homeLiteralSet = new Set<string>()
  for (const home of homes) {
    for (const rel of HOME_SECRET_SUBPATHS) {
      const joined = path.join(home, rel)
      homeSubpathSet.add(quoteSubpath(joined))
      const canonical = canonicalizeLocalPath(joined)
      if (canDenyCanonical(canonical)) homeSubpathSet.add(quoteSubpath(canonical))
    }
    for (const rel of HOME_SECRET_LITERALS) {
      const joined = path.join(home, rel)
      homeLiteralSet.add(quoteLiteral(joined))
      const canonical = canonicalizeLocalPath(joined)
      if (canDenyCanonical(canonical)) homeLiteralSet.add(quoteLiteral(canonical))
    }
  }
  if (homeSubpathSet.size > 0 || homeLiteralSet.size > 0) {
    lines.push(
      `(deny file-read* file-write* file-link file-clone ${[...homeSubpathSet, ...homeLiteralSet].join(' ')})`
    )
  }

  lines.push(
    '(deny file-read* file-write* file-link file-clone (literal "/etc/shadow") (literal "/private/etc/shadow") (literal "/etc/sudoers") (literal "/private/etc/sudoers") (subpath "/etc/sudoers.d") (subpath "/private/etc/sudoers.d"))'
  )

  if (options.networkProxyPort !== undefined) {
    lines.push(...buildMacosNetworkSandboxRules(options.networkProxyPort, canonicalTmp))
  }

  for (const root of new Set(hardRoots)) {
    lines.push(`(deny file-read* file-write* file-link file-clone ${quoteSubpath(root)})`)
  }

  return lines.join('\n')
}
