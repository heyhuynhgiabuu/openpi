/**
 * worktree.ts — Git worktree creation and cleanup for OpenPi.
 *
 * Every function creates its own simple-git instance; no shared state.
 * All paths are resolved from the repository root (the "parent" repo).
 */

import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import { assertSafeBranchName } from './gitRef'

export interface WorktreeOptions {
  /** Full path to the repository root. */
  repoPath: string
  /** Branch or commit to base the worktree on (default: HEAD). */
  baseBranch: string
  /** Full path where the worktree will be created. */
  worktreePath: string
  /** Optional branch name to create (defaults to `coca/<shortId>`). */
  branchName?: string
}

export interface CreateWorktreeResult {
  worktreePath: string
  branchName: string
}

export interface RemoveWorktreeResult {
  removed: boolean
  skippedDirty?: boolean
}

/** Generate a readable Git branch name for a managed worktree. */
export function generateWorktreeBranchName(threadId: string): string {
  const clean = threadId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8) || 'wt'
  return `coca/${clean}`
}

/**
 * Create a Git worktree on a real named branch (`git worktree add -b <branch> <path> <base>`).
 * Retries once with a short random suffix if the initial branch name already exists.
 */
export async function createWorktree(options: WorktreeOptions): Promise<CreateWorktreeResult> {
  const { repoPath, worktreePath } = options
  const baseBranch = assertSafeBranchName(options.baseBranch)
  const parentDir = path.dirname(worktreePath)
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
  }

  const git = simpleGit({ baseDir: repoPath })
  const baseName = options.branchName ?? generateWorktreeBranchName(path.basename(worktreePath))

  try {
    await git.raw(['worktree', 'add', '-b', baseName, worktreePath, baseBranch])
    return { worktreePath, branchName: baseName }
  } catch (firstErr) {
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr)
    if (!/already exists/i.test(msg)) throw firstErr
    const fallbackName = `${baseName}-${crypto.randomBytes(2).toString('hex')}`
    await git.raw(['worktree', 'add', '-b', fallbackName, worktreePath, baseBranch])
    return { worktreePath, branchName: fallbackName }
  }
}

/**
 * Returns true if the worktree has staged, unstaged, or untracked changes.
 * Fails safe to `true` on git error so uncommitted work is never destroyed.
 */
export async function isWorktreeDirty(worktreePath: string): Promise<boolean> {
  if (!isWorktree(worktreePath)) return false
  try {
    const git = simpleGit({ baseDir: worktreePath })
    const output = await git.raw(['status', '--porcelain'])
    return output.trim().length > 0
  } catch {
    return true
  }
}

/**
 * Remove a Git worktree. Refuses to delete dirty worktrees unless `force: true`.
 */
export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  options?: { force?: boolean }
): Promise<RemoveWorktreeResult> {
  if (!isWorktree(worktreePath)) return { removed: false }
  if (!options?.force && (await isWorktreeDirty(worktreePath))) {
    return { removed: false, skippedDirty: true }
  }
  try {
    const git = simpleGit({ baseDir: repoPath })
    const args = options?.force
      ? ['worktree', 'remove', '--force', worktreePath]
      : ['worktree', 'remove', worktreePath]
    await git.raw(args)
    return { removed: true }
  } catch {
    return { removed: false }
  }
}

/**
 * Check whether a directory is a valid Git worktree (has a `.git` file pointing
 * to the repo's `.git` directory, or is the main worktree with a `.git` dir).
 */
export function isWorktree(dir: string): boolean {
  const gitPath = path.join(dir, '.git')
  if (!fs.existsSync(gitPath)) return false
  return fs.statSync(gitPath).isDirectory() || fs.statSync(gitPath).isFile()
}

function readNoFollowSmallUtf8(filePath: string, maxBytes = 8192): string | null {
  let lst: fs.Stats
  try {
    lst = fs.lstatSync(filePath)
  } catch {
    return null
  }
  if (lst.isSymbolicLink() || !lst.isFile() || lst.size > maxBytes) return null
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const fst = fs.fstatSync(fd)
    if (!fst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino || fst.size > maxBytes) {
      return null
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, offset)
      if (n <= 0) break
      offset += n
    }
    return offset > maxBytes ? null : buf.subarray(0, offset).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function resolveCommonGitDir(repoPath: string): string | null {
  const dotGitPath = path.join(repoPath, '.git')
  const st = fs.lstatSync(dotGitPath)
  if (st.isSymbolicLink()) return null
  if (st.isDirectory()) return fs.realpathSync.native(dotGitPath)
  const content = readNoFollowSmallUtf8(dotGitPath)
  const match = content === null ? null : /^gitdir:\s*([^\r\n]+)$/.exec(content.trim())
  if (!match?.[1]) return null
  const gitDir = fs.realpathSync.native(path.resolve(repoPath, match[1].trim()))
  const commonPtr = readNoFollowSmallUtf8(path.join(gitDir, 'commondir'))
  if (commonPtr !== null) {
    const trimmed = commonPtr.trim()
    if (!trimmed) return null
    return fs.realpathSync.native(path.resolve(gitDir, trimmed))
  }
  return gitDir
}

/**
 * Verifies that `worktreePath` is a non-symlink linked Git worktree registered bidirectionally
 * under `rootRepoPath`'s common git dir `worktrees/<entry>` (supports linked & separate-git-dir roots).
 */
export function isLinkedWorktreeOf(worktreePath: string, rootRepoPath: string): boolean {
  try {
    const wtStat = fs.lstatSync(worktreePath)
    if (wtStat.isSymbolicLink() || !wtStat.isDirectory()) return false
    const dotGitPath = path.join(worktreePath, '.git')
    const content = readNoFollowSmallUtf8(dotGitPath)
    if (content === null) return false
    const match = /^gitdir:\s*([^\r\n]+)$/.exec(content.trim())
    if (!match?.[1]) return false
    const realGitDir = fs.realpathSync.native(path.resolve(worktreePath, match[1].trim()))
    const commonGitDir = resolveCommonGitDir(rootRepoPath)
    if (!commonGitDir) return false
    const realWorktreesDir = fs.realpathSync.native(path.join(commonGitDir, 'worktrees'))
    if (path.dirname(realGitDir) !== realWorktreesDir) return false
    const backPtr = readNoFollowSmallUtf8(path.join(realGitDir, 'gitdir'))
    if (backPtr === null) return false
    const realBackTarget = fs.realpathSync.native(path.resolve(realGitDir, backPtr.trim()))
    return realBackTarget === fs.realpathSync.native(dotGitPath)
  } catch {
    return false
  }
}

/** Get the default directory where Coca stores managed worktrees (strictly outside COCA_DATA_DIR). */
export function getWorktreeStoreDir(): string {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir()
  return path.join(home, '.coca-worktrees')
}

/** Generate a unique worktree path for a thread. */
export function generateWorktreePath(
  repoRoot: string,
  threadId: string,
  storeDir = getWorktreeStoreDir()
): string {
  const repoName =
    path
      .basename(repoRoot)
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/^\.+/, '') || 'repo'
  const cleanId = threadId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'wt'
  return path.join(storeDir, `${repoName}-${cleanId}`)
}

/** Get the current branch name of a repository. Returns 'HEAD' if detached. */
export async function getCurrentBranch(repoPath: string): Promise<string> {
  const git = simpleGit({ baseDir: repoPath })
  try {
    const branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim()
    return branch === 'HEAD' ? 'HEAD' : branch
  } catch {
    return 'HEAD'
  }
}
