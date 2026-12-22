/**
 * gitDiffStatus.ts — Git status, workspace summary, and remote URL, plus the
 * re-export surface for the diff readers that used to live here. Consumers
 * (gitHost, git IPC, tests) import from this module.
 *
 * Split for the 300-LOC cap:
 *   gitInternal.ts    — status codes, git-dir detection, content readers
 *   gitFileDiff.ts    — per-file scope chain + commit diff
 *   gitScopedDiffs.ts — staged/branch-range diffs and base detection
 *
 * All read-only operations.
 */

import { parseNumstatZEntries } from './numstatZ'
import * as fs from 'node:fs'
import * as path from 'node:path'
import simpleGit from 'simple-git'
import type { GitChangedFile, GitStatusResult, WorkspaceSummaryInfo } from '../../src/lib/ipc'
import { withGitLock } from './gitLock'
import { getWorkspaceStatus } from './gitPrefix'
import {
  detectGitOperation,
  effectiveStatus,
  isExistingNonGitDir,
  isNotGitRepoError,
} from './gitInternal'

export { effectiveStatus, resolveGitDir } from './gitInternal'
export { getGitFileDiff, getGitCommitDiff } from './gitFileDiff'
export { getGitStagedDiff, getGitBranchDiff, getGitBranchBase } from './gitScopedDiffs'

export function timestampFromDate(value: string | Date | null | undefined): number | null {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.getTime()
}

function statMtimeMs(fullPath: string): number | null {
  try {
    return fs.statSync(fullPath).mtimeMs
  } catch {
    return null
  }
}

export async function getWorkspaceSummary(cwd: string): Promise<WorkspaceSummaryInfo> {
  const git = simpleGit({ baseDir: cwd })
  const [branchResult, logResult, statusResult] = await Promise.all([
    git.branch(['--no-color']).catch(() => null),
    git.log({ maxCount: 1 }).catch(() => null),
    getWorkspaceStatus(git).catch(() => null),
  ])

  const commitTimestamp = timestampFromDate(logResult?.latest?.date ?? null)
  const fileTimestamps: number[] = []
  for (const file of statusResult?.files ?? []) {
    const ts = statMtimeMs(path.join(cwd, file.path))
    if (ts != null) fileTimestamps.push(ts)
  }
  fileTimestamps.sort((a, b) => b - a)

  const timestamps = [commitTimestamp, ...fileTimestamps].filter((t): t is number => t !== null)
  const lastModifiedAt =
    timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : null

  return {
    cwd,
    displayName: path.basename(cwd) || cwd,
    branch: branchResult?.current ?? null,
    lastModifiedAt,
  }
}

function isUnmergedStatus(index: string, workingDir: string): boolean {
  return (
    index === 'U' ||
    workingDir === 'U' ||
    (index === 'A' && workingDir === 'A') ||
    (index === 'D' && workingDir === 'D')
  )
}

export async function getGitStatus(cwd: string): Promise<GitStatusResult> {
  if (isExistingNonGitDir(cwd)) {
    throw new Error('fatal: not a git repository (or any of the parent directories): .git')
  }
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    // Paths are workspace-relative and limited to the workspace (#217); `--relative` matches.
    // `-z` numstat keys renames by their new path unambiguously; `--stat` strings can be
    // ambiguous when a file name itself contains " => " (#288 follow-up).
    const [workspaceRes, unstagedRes, stagedRes, operationRes, stashRes] = await Promise.allSettled(
      [
        getWorkspaceStatus(git),
        git.raw(['diff', '--numstat', '-z', '--no-color', '--relative']).catch(() => ''),
        git
          .raw(['diff', '--staged', '--numstat', '-z', '--no-color', '--relative'])
          .catch(() => ''),
        detectGitOperation(cwd),
        git.stashList().catch(() => ({ total: 0 })),
      ]
    )
    if (workspaceRes.status === 'rejected') throw workspaceRes.reason
    if (operationRes.status === 'rejected') throw operationRes.reason
    const { status, files: statusFiles } = workspaceRes.value
    const unstagedNumstat = unstagedRes.status === 'fulfilled' ? unstagedRes.value : ''
    const stagedNumstat = stagedRes.status === 'fulfilled' ? stagedRes.value : ''
    const operation = operationRes.value
    const stashList = stashRes.status === 'fulfilled' ? stashRes.value : { total: 0 }

    const unstagedMap = new Map<string, { added: number; removed: number }>()
    for (const entry of parseNumstatZEntries(unstagedNumstat)) {
      unstagedMap.set(entry.path, { added: entry.added, removed: entry.removed })
    }

    const stagedMap = new Map<string, { added: number; removed: number }>()
    for (const entry of parseNumstatZEntries(stagedNumstat)) {
      stagedMap.set(entry.path, { added: entry.added, removed: entry.removed })
    }

    const hasUnmerged = statusFiles.some((f) => isUnmergedStatus(f.index, f.working_dir))
    // Query HEAD only when a conflict exists so clean repos pay zero extra git spawn.
    const conflictNumstat = hasUnmerged
      ? await git
          .raw(['diff', 'HEAD', '--numstat', '-z', '--no-color', '--relative'])
          .catch(() => '')
      : ''
    const conflictMap = new Map<string, { added: number; removed: number }>()
    for (const entry of parseNumstatZEntries(conflictNumstat)) {
      conflictMap.set(entry.path, { added: entry.added, removed: entry.removed })
    }

    const files: GitChangedFile[] = statusFiles.map((f) => {
      const isStaged = f.index !== ' ' && f.index !== '?' && f.index !== ''
      const stagedStats = stagedMap.get(f.path) ?? { added: 0, removed: 0 }
      const unstagedStats = unstagedMap.get(f.path) ?? { added: 0, removed: 0 }
      const stats = isUnmergedStatus(f.index, f.working_dir)
        ? (conflictMap.get(f.path) ?? { added: 0, removed: 0 })
        : isStaged
          ? {
              added: stagedStats.added + unstagedStats.added,
              removed: stagedStats.removed + unstagedStats.removed,
            }
          : unstagedStats
      return {
        path: f.path,
        status: effectiveStatus(f.index, f.working_dir),
        staged: isStaged,
        added: stats.added,
        removed: stats.removed,
      }
    })

    const totalAdded = files.reduce((s, f) => s + f.added, 0)
    const totalRemoved = files.reduce((s, f) => s + f.removed, 0)

    return {
      branch: status.current ?? (status.detached ? 'HEAD' : ''),
      upstream: status.tracking ?? null,
      ahead: status.ahead ?? 0,
      behind: status.behind ?? 0,
      isDetached: status.detached,
      hasConflicts: status.conflicted.length > 0 || files.some((f) => f.status === 'U'),
      operation,
      stashCount: stashList.total,
      totalAdded,
      totalRemoved,
      files,
    }
  })
}

export async function getGitRemoteUrl(cwd: string): Promise<string | null> {
  if (isExistingNonGitDir(cwd)) return null
  const git = simpleGit({ baseDir: cwd })
  try {
    const remotes = await git.getRemotes(true)
    return remotes[0]?.refs?.fetch ?? null
  } catch (err) {
    if (isNotGitRepoError(err)) return null
    throw err
  }
}
