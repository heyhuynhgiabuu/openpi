/**
 * Shared internal helpers for the git read models: porcelain status-code
 * resolution, git-dir detection, and content readers. The pure ones are
 * exported so status codes, line counting, and ref resolution can be tested
 * without a repository.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import type { GitChangedFile, GitFileDiff, GitOperation } from '../../src/lib/ipc'
import { isPathInside } from '../services/shellEnv'
import { assertSafeBranchName } from './gitRef'
import { showSpec } from './gitPrefix'

const MAX_WORKING_DIFF_BYTES = 500_000

export function assertSafeGitPathspec(filePath: string): string {
  if (!filePath || filePath.includes('\0') || path.isAbsolute(filePath)) {
    throw new Error('Invalid git file path')
  }
  const segments = filePath.split(/[\\/]/)
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error('Invalid git file path')
  }
  return filePath
}

/** Disable glob/magic pathspec expansion so `*` or `:(top)` can never widen a mutation. */
export function literalPathspec(filePath: string): string {
  return `:(literal)${filePath}`
}

export function effectiveStatus(index: string, workingDir: string): GitChangedFile['status'] {
  if (index === 'U' || workingDir === 'U') return 'U'
  // Prefer staged status; fall back to working-dir status.
  const s = index !== ' ' && index !== '?' && index !== '' ? index : workingDir
  if (s === 'A') return 'A'
  if (s === 'D') return 'D'
  if (s === 'R') return 'R'
  if (s === '?') return '?'
  return 'M'
}

export async function readGitText(
  git: ReturnType<typeof simpleGit>,
  spec: string
): Promise<string | null> {
  try {
    return await git.raw(['show', spec])
  } catch {
    return null
  }
}

/** Resolve a worktree file without following symlinks out of the worktree. */
function resolveWorkingTarget(cwd: string, filePath: string): { target: string; stat: fs.Stats } {
  const fullPath = path.resolve(cwd, filePath)
  const realCwd = fs.realpathSync(cwd)
  const realParent = fs.realpathSync(path.dirname(fullPath))
  if (!isPathInside(realCwd, realParent)) throw new Error('Path escapes worktree')
  const target = path.join(realParent, path.basename(fullPath))
  return { target, stat: fs.lstatSync(target) }
}

export function readWorkingText(cwd: string, filePath: string): string | null {
  try {
    const { target, stat } = resolveWorkingTarget(cwd, filePath)
    // Git stores a symlink as its target string; never follow it out of the worktree.
    if (stat.isSymbolicLink()) return fs.readlinkSync(target)
    if (!stat.isFile() || stat.size > MAX_WORKING_DIFF_BYTES) return null
    return fs.readFileSync(target, 'utf8')
  } catch {
    return null
  }
}

/** First MAX_WORKING_DIFF_BYTES of an oversize regular file, cut at the last full line. */
export function readWorkingPreview(
  cwd: string,
  filePath: string
): { content: string; totalBytes: number } | null {
  try {
    const { target, stat } = resolveWorkingTarget(cwd, filePath)
    if (!stat.isFile() || stat.size <= MAX_WORKING_DIFF_BYTES) return null
    const buffer = Buffer.alloc(MAX_WORKING_DIFF_BYTES)
    const fd = fs.openSync(target, 'r')
    try {
      const read = fs.readSync(fd, buffer, 0, MAX_WORKING_DIFF_BYTES, 0)
      const text = buffer.subarray(0, read).toString('utf8')
      const lastNewline = text.lastIndexOf('\n')
      return {
        content: lastNewline >= 0 ? text.slice(0, lastNewline + 1) : text,
        totalBytes: stat.size,
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return null
  }
}

async function resolveMergeBase(
  git: ReturnType<typeof simpleGit>,
  baseRef: string
): Promise<string> {
  const mergeBase = await git.raw(['merge-base', baseRef, 'HEAD']).catch(() => '')
  return mergeBase.trim() || baseRef
}

export async function readDiffContents(
  cwd: string,
  git: ReturnType<typeof simpleGit>,
  filePath: string,
  source: 'working' | 'index' | 'branch',
  baseRef?: string
): Promise<Pick<GitFileDiff, 'oldContent' | 'newContent'>> {
  if (source === 'branch') {
    const base = baseRef ? await resolveMergeBase(git, assertSafeBranchName(baseRef)) : 'HEAD'
    const [oldContent, newContent] = await Promise.all([
      readGitText(git, showSpec(base, filePath)),
      readGitText(git, showSpec('HEAD', filePath)),
    ])
    return { oldContent: oldContent ?? '', newContent: newContent ?? '' }
  }
  // `./` resolves the path against the cwd, so subfolder workspaces read the right blob (#217).
  const indexContent = await readGitText(git, showSpec('', filePath))
  if (source === 'index') {
    const headContent = (await readGitText(git, showSpec('HEAD', filePath))) ?? ''
    return { oldContent: headContent, newContent: indexContent ?? '' }
  }
  // Unstaged changes are working tree vs index, so staged hunks are not shown again. An unmerged
  // path has no stage-0 entry during a conflict; fall back to HEAD (ours) as before.
  const oldContent = indexContent ?? (await readGitText(git, showSpec('HEAD', filePath))) ?? ''
  const working = readWorkingText(cwd, filePath)
  // Present but unreadable (over the size cap, escaping symlink parent): omit contents so the
  // renderer falls back to rawPatch instead of showing every line as removed.
  if (working === null && fs.existsSync(path.resolve(cwd, filePath))) return {}
  return { oldContent, newContent: working ?? '' }
}

export function resolveGitDir(cwd: string, gitDir: string): string {
  if (gitDir.startsWith('/')) return gitDir
  return path.resolve(cwd, gitDir)
}

function gitFileExists(gitDir: string, name: string): boolean {
  return fs.existsSync(path.join(gitDir, name))
}

function gitDirExists(gitDir: string, name: string): boolean {
  try {
    return fs.statSync(path.join(gitDir, name)).isDirectory()
  } catch {
    return false
  }
}

export function isNotGitRepoError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /not a git repository/i.test(msg)
}

function isBareGitDir(dir: string): boolean {
  return gitFileExists(dir, 'HEAD') && gitDirExists(dir, 'objects') && gitDirExists(dir, 'refs')
}

export function isExistingNonGitDir(cwd: string): boolean {
  if (process.env.GIT_DIR) return false
  try {
    if (!fs.statSync(cwd).isDirectory()) return false
  } catch {
    return false
  }
  let dir = path.resolve(cwd)
  while (true) {
    if (fs.existsSync(path.join(dir, '.git')) || isBareGitDir(dir)) return false
    const parent = path.dirname(dir)
    if (parent === dir) return true
    dir = parent
  }
}

export async function detectGitOperation(cwd: string): Promise<GitOperation> {
  const git = simpleGit({ baseDir: cwd })
  const rawGitDir = await git.raw(['rev-parse', '--git-dir']).catch(() => '')
  const gitDir = resolveGitDir(cwd, rawGitDir.trim())
  if (gitFileExists(gitDir, 'MERGE_HEAD')) return 'merge'
  if (gitDirExists(gitDir, 'rebase-merge') || gitDirExists(gitDir, 'rebase-apply')) return 'rebase'
  if (gitFileExists(gitDir, 'CHERRY_PICK_HEAD')) return 'cherry-pick'
  return 'none'
}
