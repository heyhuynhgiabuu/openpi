/**
 * worktree.ts — Git worktree creation and cleanup for OpenPi.
 *
 * Every function creates its own simple-git instance; no shared state.
 * All paths are resolved from the repository root (the "parent" repo).
 */

import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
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
  /** Optional branch name to create (defaults to `openpi/<shortId>`). */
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
  return `openpi/${clean}`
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
    fs.mkdirSync(parentDir, { recursive: true })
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

/** List all Git worktrees for a repo, returning their paths. */
export async function listWorktreePaths(repoPath: string): Promise<string[]> {
  const git = simpleGit({ baseDir: repoPath })
  const output = await git.raw(['worktree', 'list', '--porcelain'])
  const paths: string[] = []
  for (const line of output.split('\n')) {
    if (line.startsWith('worktree ')) {
      paths.push(line.slice('worktree '.length).trim())
    }
  }
  return paths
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

/** Get the default directory where OpenPi stores managed worktrees. */
export function getWorktreeStoreDir(): string {
  const home = process.env.HOME || process.env.USERPROFILE || ''
  return path.join(home, '.openpi', 'worktrees')
}

/** Generate a unique worktree path for a thread. */
export function generateWorktreePath(repoRoot: string, threadId: string): string {
  const storeDir = getWorktreeStoreDir()
  const repoName = path.basename(repoRoot)
  return path.join(storeDir, `${repoName}-${threadId}`)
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
