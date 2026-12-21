/**
 * Range-scoped diff readers: everything staged, a whole branch against its
 * base, and base-branch detection. All read-only.
 */

import { parseNumstatZEntries } from './numstatZ'
import simpleGit from 'simple-git'
import type { GitFileDiff } from '../../src/lib/ipc'
import { countDiffLines, detectPatchFileLifecycle } from '../../src/lib/diffCount'
import { withGitLock } from './gitLock'
import { literalPathspec, readTruncatedDiffBytes } from './gitInternal'
import { runBoundedGitDiff } from './gitPatchTruncate'
import { getWorkspacePrefix, toWorkspacePath } from './gitPrefix'
import { assertSafeBranchName } from './gitRef'

export interface ScopedDiffOptions {
  /** Rejects repo-root-relative paths (source or destination) before diffing. */
  readonly excludeRepoPath?: (repoRoot: string, repoPath: string) => boolean
}

function toTopLiteralPathspec(repoPath: string): string {
  return `:(top,literal)${repoPath}`
}

async function resolveScopedContext(git: ReturnType<typeof simpleGit>, opts?: ScopedDiffOptions) {
  const prefix = await getWorkspacePrefix(git)
  const repoRoot = opts?.excludeRepoPath
    ? (await git.raw(['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')
    : ''
  return { prefix, repoRoot }
}

async function buildScopedPatchDiff(
  cwd: string,
  git: ReturnType<typeof simpleGit>,
  filePath: string,
  patch: { stdout: string; truncated: boolean },
  source: 'index' | 'branch',
  baseRef?: string,
  fromPath?: string
): Promise<GitFileDiff> {
  const { added, removed } = countDiffLines(patch.stdout)
  const { isNew, isDeleted } = detectPatchFileLifecycle(patch.stdout)
  const diff: GitFileDiff = {
    path: filePath,
    rawPatch: patch.stdout,
    totalAdded: added,
    totalRemoved: removed,
    isNew,
    isDeleted,
  }
  if (patch.truncated) {
    diff.truncatedFromBytes = await readTruncatedDiffBytes(
      cwd,
      git,
      filePath,
      source,
      baseRef,
      fromPath
    )
  }
  return diff
}

/**
 * Get the diff of all staged files (`git diff --staged`).
 * Returns a record keyed by file path, or null if none.
 */
async function collectScopedDiffs(
  cwd: string,
  source: 'index' | 'branch',
  diffArgs: readonly string[],
  baseBranch?: string,
  opts?: ScopedDiffOptions
): Promise<Record<string, GitFileDiff> | null> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      const { prefix, repoRoot } = await resolveScopedContext(git, opts)
      // `-M` overrides `diff.renames=false`; `--no-relative` overrides `diff.relative=true` so cross-boundary `from` paths stay repo-root-relative.
      const summary = parseNumstatZEntries(
        await git.raw(['diff', '-M', '--no-relative', '--numstat', '-z', '--no-color', ...diffArgs])
      )
      if (!summary.length) return null

      const result: Record<string, GitFileDiff> = {}
      for (const f of summary) {
        const wsDest = toWorkspacePath(prefix, f.path)
        const repoFrom = f.from ?? undefined
        const wsFrom = repoFrom === undefined ? null : toWorkspacePath(prefix, repoFrom)
        if (wsDest === null && wsFrom === null) continue
        if (
          opts?.excludeRepoPath &&
          (opts.excludeRepoPath(repoRoot, f.path) ||
            (repoFrom !== undefined && opts.excludeRepoPath(repoRoot, repoFrom)))
        ) {
          continue
        }
        const isMoveOut = wsDest === null && wsFrom !== null
        const filePath = isMoveOut ? wsFrom : (wsDest ?? f.path)
        const patchSpecs = isMoveOut
          ? [literalPathspec(wsFrom)]
          : repoFrom === undefined
            ? [literalPathspec(filePath)]
            : [
                wsFrom === null ? toTopLiteralPathspec(repoFrom) : literalPathspec(wsFrom),
                literalPathspec(filePath),
              ]
        const patch = await runBoundedGitDiff(cwd, [
          'diff',
          '-M',
          '--no-color',
          '--relative',
          ...diffArgs,
          '--unified=3',
          '--',
          ...patchSpecs,
        ])
        result[filePath] = await buildScopedPatchDiff(
          cwd,
          git,
          filePath,
          patch,
          source,
          baseBranch,
          isMoveOut ? undefined : (wsFrom ?? undefined)
        )
      }
      return Object.keys(result).length > 0 ? result : null
    } catch {
      return null
    }
  })
}

export async function getGitStagedDiff(
  cwd: string,
  opts?: ScopedDiffOptions
): Promise<Record<string, GitFileDiff> | null> {
  return collectScopedDiffs(cwd, 'index', ['--cached'], undefined, opts)
}

/**
 * Get diff between the current branch and a base branch.
 * Returns a record keyed by file path, or null on error.
 */
export async function getGitBranchDiff(
  cwd: string,
  baseBranch?: string,
  opts?: ScopedDiffOptions
): Promise<Record<string, GitFileDiff> | null> {
  const effectiveBase = assertSafeBranchName(baseBranch ?? 'main')
  return collectScopedDiffs(cwd, 'branch', [`${effectiveBase}...HEAD`], effectiveBase, opts)
}

/**
 * Auto-detect the base branch (main/master) for the current repo.
 */
export async function getGitBranchBase(cwd: string): Promise<string | null> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      const branches = ['main', 'master', 'develop']
      for (const b of branches) {
        const exists = await git.raw(['rev-parse', '--verify', b]).catch(() => null)
        if (exists?.trim()) return b
      }
      // Fallback: use the upstream tracking branch
      const status = await git.status()
      if (status.tracking) {
        const match = status.tracking.match(/^[^/]+\/(.+)$/)
        if (match) return match[1]
      }
      return null
    } catch {
      return null
    }
  })
}
