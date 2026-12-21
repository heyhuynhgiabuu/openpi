/**
 * Range-scoped diff readers: everything staged, a whole branch against its
 * base, and base-branch detection. All read-only.
 */

import { parseNumstatZEntries } from './numstatZ'
import simpleGit from 'simple-git'
import type { GitFileDiff } from '../../src/lib/ipc'
import { countDiffLines, detectPatchFileLifecycle } from '../../src/lib/diffCount'
import { withGitLock } from './gitLock'
import { readTruncatedDiffBytes } from './gitInternal'
import { runBoundedGitDiff } from './gitPatchTruncate'
import { assertSafeBranchName } from './gitRef'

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
export async function getGitStagedDiff(cwd: string): Promise<Record<string, GitFileDiff> | null> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      // `-z` numstat names renames unambiguously so staged renames diff both sides.
      const summary = parseNumstatZEntries(
        await git.raw(['diff', '--cached', '--numstat', '-z', '--no-color', '--relative'])
      )
      if (!summary.length) return null

      const result: Record<string, GitFileDiff> = {}
      for (const f of summary) {
        const from = f.from ?? undefined
        const filePath = f.path
        const patch = await runBoundedGitDiff(cwd, [
          'diff',
          '--no-color',
          '--relative',
          '--staged',
          '--unified=3',
          '--',
          ...(from === undefined ? [filePath] : [from, filePath]),
        ])
        result[filePath] = await buildScopedPatchDiff(
          cwd,
          git,
          filePath,
          patch,
          'index',
          undefined,
          from
        )
      }
      return result
    } catch {
      return null
    }
  })
}

/**
 * Get diff between the current branch and a base branch.
 * Returns a record keyed by file path, or null on error.
 */
export async function getGitBranchDiff(
  cwd: string,
  baseBranch?: string
): Promise<Record<string, GitFileDiff> | null> {
  const effectiveBase = assertSafeBranchName(baseBranch ?? 'main')
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      // `-z` numstat names renames unambiguously; `--stat` strings can be ambiguous when a
      // file name itself contains " => " (#288 follow-up).
      const summary = parseNumstatZEntries(
        await git.raw([
          'diff',
          '--numstat',
          '-z',
          '--no-color',
          '--relative',
          `${effectiveBase}...HEAD`,
        ])
      )
      if (!summary.length) return null

      const result: Record<string, GitFileDiff> = {}
      for (const f of summary) {
        // A rename is one entry with a `from`; key it by the destination and diff both
        // sides, or the patch would read as a whole new file.
        const from = f.from ?? undefined
        const filePath = f.path
        const patch = await runBoundedGitDiff(cwd, [
          'diff',
          '--no-color',
          '--relative',
          `${effectiveBase}...HEAD`,
          '--unified=3',
          '--',
          ...(from === undefined ? [filePath] : [from, filePath]),
        ])
        result[filePath] = await buildScopedPatchDiff(
          cwd,
          git,
          filePath,
          patch,
          'branch',
          effectiveBase,
          from
        )
      }
      return result
    } catch {
      return null
    }
  })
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
