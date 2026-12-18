import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SandboxStatus } from '../../src/lib/permissionTypes'
import { buildMacosNetworkSandboxRules } from './macosSandboxNetwork'
import { canonicalizeLocalPath, getHardProtectedRoots, isUnder } from './protectedPathsNorm'
export {
  probeMacosSandbox,
  resetMacosSandboxProbeForTests,
  warmMacosSandbox,
  type ProbeMacosSandboxOptions,
} from './macosSandboxProbe'

export type { SandboxStatus }

export const MACOS_SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec'
const MAX_GIT_POINTER_BYTES = 8192

const SSH_PRIVATE_KEY_NAMES = [
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'id_ed25519_sk',
  'id_ecdsa_sk',
] as const

const HOME_SECRET_SUBPATHS = ['.ssh', '.aws', '.kube', '.gnupg', '.pi/agent/auth'] as const

const HOME_SECRET_LITERALS = [
  '.pi/agent/auth.json',
  '.bash_history',
  '.zsh_history',
  '.fish_history',
  '.local/share/fish/fish_history',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.docker/config.json',
] as const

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

export function isUnsafeWorkspaceRoot(canonicalWs: string): boolean {
  const trimmed = canonicalWs.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) return true
  return trimmed === '/' || /^\/+$/.test(trimmed) || path.parse(trimmed).root === trimmed
}

function readBoundedText(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > MAX_GIT_POINTER_BYTES) return null
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

/**
 * Resolve `.git` directory and (for worktrees/submodules) its `gitdir` + `commondir` so
 * git metadata remains readable for `git status/diff/log` while writes stay kernel-denied.
 */
export function resolveWorkspaceGitDirs(workspacePath: string): string[] {
  const canonicalWs = canonicalizeLocalPath(workspacePath)
  let cursor = canonicalWs
  for (;;) {
    const dotGit = path.join(cursor, '.git')
    try {
      const stat = fs.lstatSync(dotGit)
      if (stat.isDirectory()) {
        return [canonicalizeLocalPath(dotGit)]
      }
      if (stat.isFile()) {
        const text = readBoundedText(dotGit)
        const match = text ? /^gitdir:\s*(.+)$/m.exec(text) : null
        if (!match) return []
        const rawGitDir = match[1].trim()
        if (!rawGitDir) return []
        const gitDir = canonicalizeLocalPath(path.resolve(cursor, rawGitDir))
        const result = new Set<string>([gitDir])
        const commonText = readBoundedText(path.join(gitDir, 'commondir'))
        const rawCommon = commonText?.trim()
        if (rawCommon) {
          result.add(canonicalizeLocalPath(path.resolve(gitDir, rawCommon)))
        }
        return [...result]
      }
      return []
    } catch {
      const parent = path.dirname(cursor)
      if (parent === cursor) return []
      cursor = parent
    }
  }
}

export function ensureSandboxTmpDir(workspacePath: string, baseTmpDir?: string): string {
  const canonicalWs = canonicalizeLocalPath(workspacePath)
  const realTmpBase = canonicalizeLocalPath(baseTmpDir ?? os.tmpdir())
  const hash = createHash('sha256').update(canonicalWs).digest('hex').slice(0, 12)
  const dir = path.join(realTmpBase, `openpi-sb-${hash}`)
  try {
    const stat = fs.lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Sandbox temp directory must be a real directory, not a symlink')
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true, mode: 0o700 })
  const canonicalDir = canonicalizeLocalPath(dir)
  if (!isUnder(canonicalDir, realTmpBase)) {
    throw new Error('Sandbox temp directory escaped temp base')
  }
  return canonicalDir
}

function uniqueHomes(homeDir?: string): string[] {
  const raw = homeDir ?? os.homedir()
  const resolved = path.resolve(raw)
  const canonical = canonicalizeLocalPath(resolved)
  return canonical === resolved ? [resolved] : [resolved, canonical]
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
  const safeEnvSuffix = [
    asciiCaseInsensitiveRegex('example'),
    asciiCaseInsensitiveRegex('sample'),
    asciiCaseInsensitiveRegex('template'),
    asciiCaseInsensitiveRegex('dist'),
  ].join('|')

  const gitDirs = options.gitDirs ?? resolveWorkspaceGitDirs(canonicalWs)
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
  lines.push(
    `(deny file-read* file-write* file-link file-clone (regex #"/${ciEnv}($|\\.|/)"))`,
    `(allow file-read* (regex #"/${ciEnv}\\.(${safeEnvSuffix})$"))`,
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

  const canDenyCanonical = (p: string): boolean =>
    !isUnsafeWorkspaceRoot(p) && p !== '/dev' && !p.startsWith('/dev/')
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
