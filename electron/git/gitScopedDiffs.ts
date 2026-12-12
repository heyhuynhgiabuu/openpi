/**
 * Range-scoped diff readers: everything staged, a whole branch against its
 * base, and base-branch detection. All read-only.
 */

import { parseNumstatZEntries } from './numstatZ'
import simpleGit from 'simple-git'
import type { GitFileDiff } from '../../src/lib/ipc'
import { countDiffLines } from '../../src/lib/diffCount'
import { withGitLock } from './gitLock'
import { assertSafeBranchName } from './gitRef'

/**
 * Get the diff of all staged files (`git diff --staged`).
 * Returns a record keyed by file path, or null if none.
 */
export async function getGitStagedDiff(cwd: string): Promise<Record<string, GitFileDiff> | null> {
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    try {
      // Workspace-relative and limited to the workspace (#217).
      const stagedFiles = (await git.raw(['diff', '--cached', '--name-only', '--relative', '-z']))
        .split('\0')
        .filter(Boolean)
      if (!stagedFiles.length) return null

      const result: Record<string, GitFileDiff> = {}
      for (const f of stagedFiles) {
        const raw = await git.raw([
          'diff',
          '--no-color',
          '--relative',
          '--staged',
          '--unified=3',
          '--',
          f,
        ])
        const { added, removed } = countDiffLines(raw)
        result[f] = {
          path: f,
          rawPatch: raw,
          totalAdded: added,
          totalRemoved: removed,
          isNew: added > 0 && removed === 0,
          isDeleted: removed > 0 && added === 0,
        }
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
        const raw = await git.raw([
          'diff',
          '--no-color',
          '--relative',
          `${effectiveBase}...HEAD`,
          '--unified=3',
          '--',
          ...(from === undefined ? [filePath] : [from, filePath]),
        ])
        const { added, removed } = countDiffLines(raw)
        result[filePath] = {
          path: filePath,
          rawPatch: raw,
          totalAdded: added,
          totalRemoved: removed,
          isNew: added > 0 && removed === 0,
          isDeleted: removed > 0 && added === 0,
        }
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
