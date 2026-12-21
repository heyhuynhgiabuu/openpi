/**
 * Per-file diff readers: the auto/staged/branch/working scope chain for one
 * path, and the commit diff reader. All read-only.
 */

import simpleGit from 'simple-git'
import type { GitFileDiff } from '../../src/lib/ipc'
import {
  countContentLines,
  countDiffLines,
  detectPatchFileLifecycle,
} from '../../src/lib/diffCount'
import { withGitLock } from './gitLock'
import {
  effectiveStatus,
  literalPathspec,
  readDiffContents,
  readTruncatedDiffBytes,
  readWorkingPreview,
  readWorkingText,
} from './gitInternal'
import { runBoundedGitDiff } from './gitPatchTruncate'
import { getWorkspaceStatus } from './gitPrefix'
import { assertCommitHash, assertSafeBranchName } from './gitRef'

function emptyFileDiff(filePath: string): GitFileDiff {
  return {
    path: filePath,
    rawPatch: '',
    totalAdded: 0,
    totalRemoved: 0,
    isNew: false,
    isDeleted: false,
  }
}

async function buildTrackedFileDiff(
  cwd: string,
  git: ReturnType<typeof simpleGit>,
  filePath: string,
  patch: { stdout: string; truncated: boolean },
  source: 'working' | 'index' | 'branch',
  options: { baseRef?: string } = {}
): Promise<GitFileDiff> {
  const { added, removed } = countDiffLines(patch.stdout)
  const { isNew, isDeleted } = detectPatchFileLifecycle(patch.stdout)
  const baseDiff: GitFileDiff = {
    path: filePath,
    rawPatch: patch.stdout,
    totalAdded: added,
    totalRemoved: removed,
    isNew,
    isDeleted,
  }
  if (patch.truncated) {
    return {
      ...baseDiff,
      truncatedFromBytes: await readTruncatedDiffBytes(cwd, git, filePath, source, options.baseRef),
    }
  }
  return {
    ...baseDiff,
    ...(await readDiffContents(cwd, git, filePath, source, options.baseRef)),
  }
}

async function readUntrackedFileDiff(
  cwd: string,
  git: ReturnType<typeof simpleGit>,
  filePath: string
): Promise<GitFileDiff> {
  const status = await getWorkspaceStatus(git).catch(() => null)
  const isUntracked =
    status?.files.some(
      (file) => file.path === filePath && effectiveStatus(file.index, file.working_dir) === '?'
    ) ?? false
  const workingContent = readWorkingText(cwd, filePath)
  if (isUntracked && workingContent !== null) {
    return {
      path: filePath,
      rawPatch: '',
      oldContent: '',
      newContent: workingContent,
      totalAdded: countContentLines(workingContent),
      totalRemoved: 0,
      isNew: true,
      isDeleted: false,
    }
  }
  const preview = isUntracked ? readWorkingPreview(cwd, filePath) : null
  if (preview) {
    return {
      path: filePath,
      rawPatch: '',
      oldContent: '',
      newContent: preview.content,
      totalAdded: countContentLines(preview.content),
      totalRemoved: 0,
      isNew: true,
      isDeleted: false,
      truncatedFromBytes: preview.totalBytes,
    }
  }
  return emptyFileDiff(filePath)
}

export async function getGitFileDiff(
  cwd: string,
  filePath: string,
  options: { scope?: 'unstaged' | 'staged' | 'branch' | 'auto'; baseBranch?: string } = {}
): Promise<GitFileDiff> {
  if (options.baseBranch !== undefined) assertSafeBranchName(options.baseBranch)
  return withGitLock(cwd, async () => {
    const git = simpleGit({ baseDir: cwd })
    const scope = options.scope ?? 'auto'
    try {
      // ─── Branch scope: merge-base(base, HEAD) vs HEAD ───────────────────
      if (scope === 'branch') {
        const base = options.baseBranch ?? 'main'
        const patch = await runBoundedGitDiff(cwd, [
          'diff',
          '--no-color',
          '--relative',
          `${base}...HEAD`,
          '--unified=3',
          '--',
          literalPathspec(filePath),
        ])
        if (!patch.stdout.trim()) return emptyFileDiff(filePath)
        return buildTrackedFileDiff(cwd, git, filePath, patch, 'branch', {
          baseRef: base,
        })
      }

      // ─── Staged scope: index vs HEAD ─────────────────────────────────────
      if (scope === 'staged') {
        const patch = await runBoundedGitDiff(cwd, [
          'diff',
          '--no-color',
          '--relative',
          '--staged',
          '--unified=3',
          '--',
          literalPathspec(filePath),
        ])
        if (!patch.stdout.trim()) return emptyFileDiff(filePath)
        return buildTrackedFileDiff(cwd, git, filePath, patch, 'index')
      }

      // ─── Unstaged scope: working tree vs index ───────────────────────────
      if (scope === 'unstaged') {
        const patch = await runBoundedGitDiff(cwd, [
          'diff',
          '--no-color',
          '--relative',
          '--unified=3',
          '--',
          literalPathspec(filePath),
        ])
        if (!patch.stdout.trim()) return readUntrackedFileDiff(cwd, git, filePath)
        return buildTrackedFileDiff(cwd, git, filePath, patch, 'working')
      }

      // ─── Auto scope: fallback chain (unstaged → staged → untracked) ──────
      const patch = await runBoundedGitDiff(cwd, [
        'diff',
        '--no-color',
        '--relative',
        '--unified=3',
        '--',
        literalPathspec(filePath),
      ])
      if (!patch.stdout.trim()) {
        const stagedPatch = await runBoundedGitDiff(cwd, [
          'diff',
          '--no-color',
          '--relative',
          '--staged',
          '--unified=3',
          '--',
          literalPathspec(filePath),
        ])
        if (!stagedPatch.stdout.trim()) return readUntrackedFileDiff(cwd, git, filePath)
        return buildTrackedFileDiff(cwd, git, filePath, stagedPatch, 'index')
      }
      return buildTrackedFileDiff(cwd, git, filePath, patch, 'working')
    } catch {
      return {
        path: filePath,
        rawPatch: '',
        totalAdded: 0,
        totalRemoved: 0,
        isNew: false,
        isDeleted: false,
      }
    }
  })
}

export async function getGitCommitDiff(
  cwd: string,
  hash: string,
  filePath?: string
): Promise<GitFileDiff> {
  assertCommitHash(hash)
  const git = simpleGit({ baseDir: cwd })
  try {
    const args = [
      'diff-tree',
      '--no-commit-id',
      '--no-color',
      '--relative',
      '-r',
      '-p',
      hash,
      '--unified=3',
    ]
    if (filePath) args.push('--', literalPathspec(filePath))
    const raw = await git.raw(args)
    const { added, removed } = countDiffLines(raw)
    const { isNew, isDeleted } = filePath
      ? detectPatchFileLifecycle(raw)
      : { isNew: false, isDeleted: false }
    return {
      path: filePath ?? hash,
      rawPatch: raw,
      totalAdded: added,
      totalRemoved: removed,
      isNew,
      isDeleted,
    }
  } catch {
    return {
      path: filePath ?? hash,
      rawPatch: '',
      totalAdded: 0,
      totalRemoved: 0,
      isNew: false,
      isDeleted: false,
    }
  }
}
