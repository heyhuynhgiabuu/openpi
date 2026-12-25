import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canonicalizeLocalPath, isUnder } from './protectedPathsNorm'

const MAX_GIT_POINTER_BYTES = 8192

export const SSH_PRIVATE_KEY_NAMES = [
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'id_ed25519_sk',
  'id_ecdsa_sk',
] as const

const SSH_PRIVATE_KEY_SET: ReadonlySet<string> = new Set<string>(SSH_PRIVATE_KEY_NAMES)

export const HOME_SECRET_SUBPATHS = ['.ssh', '.aws', '.kube', '.gnupg', '.pi/agent/auth'] as const

export const HOME_SECRET_LITERALS = [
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

/**
 * Default-on macOS Seatbelt read-side deny list (`policy.sandbox_strict_home_reads`).
 * Preserves dev toolchains (`~/.config/git`, `~/.nvm`, `~/.cargo`, `~/.rustup`, `~/.pyenv`, `~/.local`).
 */
export const STRICT_HOME_READ_DENY_SUBPATHS = [
  'Documents',
  'Desktop',
  'Downloads',
  'Movies',
  'Pictures',
  'Music',
  'Library/Keychains',
  'Library/Mail',
  'Library/Messages',
  'Library/Safari',
  'Library/Mobile Documents',
  'Library/Cookies',
  'Library/Group Containers',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
  'Library/Application Support/Arc',
  'Library/Application Support/BraveSoftware/Brave-Browser',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/1Password',
  '.config/gh',
  '.config/gcloud',
  '.config/op',
  '.config/1Password',
  '.config/hub',
  '.config/rclone',
  '.config/stripe',
  '.config/vercel',
  '.config/netlify',
  '.config/supabase',
  '.config/heroku',
  '.config/doctl',
  '.wrangler',
] as const

export const SAFE_ENV_TEMPLATE_SUFFIXES = ['example', 'sample', 'template', 'dist'] as const

const SAFE_ENV_FILE_RE = /^\.env\.(?:example|sample|template|dist)$/i

export function isSafeEnvFileName(name: string): boolean {
  return SAFE_ENV_FILE_RE.test(name)
}

export function isEnvSecretFileName(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower !== '.env' && !lower.startsWith('.env.')) return false
  return !isSafeEnvFileName(name)
}

export function isSshPrivateKeyFileName(name: string): boolean {
  return SSH_PRIVATE_KEY_SET.has(name.toLowerCase())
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

function isGenuineGitDir(dirPath: string): boolean {
  try {
    const dirStat = fs.lstatSync(dirPath)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return false
    const headPath = path.join(dirPath, 'HEAD')
    const headStat = fs.lstatSync(headPath)
    if (headStat.isSymbolicLink() || !headStat.isFile()) return false
    const headText = readBoundedText(headPath)
    if (!headText || !/^(ref:\s+\S+|[0-9a-f]{40,64})\s*$/.test(headText)) return false
    try {
      const objectsStat = fs.lstatSync(path.join(dirPath, 'objects'))
      if (!objectsStat.isSymbolicLink() && objectsStat.isDirectory()) return true
    } catch {
      // Fall through to commondir check for linked worktrees.
    }
    const commonStat = fs.lstatSync(path.join(dirPath, 'commondir'))
    return !commonStat.isSymbolicLink() && commonStat.isFile()
  } catch {
    return false
  }
}

export interface ResolvedWorkspaceGit {
  gitDirs: string[]
  dotGitFile: string | null
}

/**
 * Resolve `.git` directory and (for worktrees/submodules) its `gitdir`, `commondir`, and
 * `.git` pointer file so git metadata stays readable for `git status/diff/log` while writes
 * remain kernel-denied.
 */
export function resolveWorkspaceGitMetadata(workspacePath: string): ResolvedWorkspaceGit {
  const canonicalWs = canonicalizeLocalPath(workspacePath)
  let cursor = canonicalWs
  for (;;) {
    const dotGit = path.join(cursor, '.git')
    try {
      const stat = fs.lstatSync(dotGit)
      if (stat.isDirectory()) {
        return { gitDirs: [canonicalizeLocalPath(dotGit)], dotGitFile: null }
      }
      if (stat.isFile()) {
        const canonicalDotGit = canonicalizeLocalPath(dotGit)
        const text = readBoundedText(dotGit)
        const match = text ? /^gitdir:\s*(.+)$/m.exec(text) : null
        if (!match) return { gitDirs: [], dotGitFile: canonicalDotGit }
        const rawGitDir = match[1].trim()
        if (!rawGitDir) return { gitDirs: [], dotGitFile: canonicalDotGit }
        const gitDir = canonicalizeLocalPath(path.resolve(cursor, rawGitDir))
        if (!isGenuineGitDir(gitDir)) return { gitDirs: [], dotGitFile: canonicalDotGit }
        const result = new Set<string>([gitDir])
        const commonText = readBoundedText(path.join(gitDir, 'commondir'))
        const rawCommon = commonText?.trim()
        if (rawCommon) {
          const commonDir = canonicalizeLocalPath(path.resolve(gitDir, rawCommon))
          if (isGenuineGitDir(commonDir)) result.add(commonDir)
        }
        return { gitDirs: [...result], dotGitFile: canonicalDotGit }
      }
      return { gitDirs: [], dotGitFile: null }
    } catch {
      const parent = path.dirname(cursor)
      if (parent === cursor) return { gitDirs: [], dotGitFile: null }
      cursor = parent
    }
  }
}

export function resolveWorkspaceGitDirs(workspacePath: string): string[] {
  return resolveWorkspaceGitMetadata(workspacePath).gitDirs
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

export function assertSafeOwnedDir(dir: string, realRoot: string, label = 'sandbox'): string {
  const st = fs.lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(
      `Refusing unsafe ${label} directory "${dir}" (must be a real directory, not a symlink)`
    )
  }
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null
  if (currentUid !== null && st.uid !== currentUid) {
    throw new Error(`Refusing ${label} directory "${dir}" owned by another user`)
  }
  const canonical = canonicalizeLocalPath(dir)
  if (!isUnder(canonical, realRoot) || isUnsafeWorkspaceRoot(canonical)) {
    throw new Error(`Refusing ${label} directory "${dir}" outside temp root`)
  }
  return canonical
}

export function ensureSafeOwnedDir(dir: string, realRoot: string, label = 'sandbox'): string {
  try {
    return assertSafeOwnedDir(dir, realRoot, label)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
  }
  return assertSafeOwnedDir(dir, realRoot, label)
}

export function ensureSandboxTmpDir(workspacePath: string, baseTmpDir?: string): string {
  const canonicalWs = canonicalizeLocalPath(workspacePath)
  const realTmpBase = canonicalizeLocalPath(baseTmpDir ?? os.tmpdir())
  const hash = createHash('sha256').update(canonicalWs).digest('hex').slice(0, 12)
  const dir = path.join(realTmpBase, `coca-sb-${hash}`)
  const canonicalDir = ensureSafeOwnedDir(dir, realTmpBase, 'sandbox temp')
  ensureSafeOwnedDir(path.join(canonicalDir, 'cache'), canonicalDir, 'sandbox cache')
  return canonicalDir
}

export function uniqueHomes(homeDir?: string): string[] {
  const raw = homeDir ?? os.homedir()
  const resolved = path.resolve(raw)
  const canonical = canonicalizeLocalPath(resolved)
  return canonical === resolved ? [resolved] : [resolved, canonical]
}

export function isDevPath(canonicalPath: string): boolean {
  return canonicalPath === '/dev' || canonicalPath.startsWith('/dev/')
}
