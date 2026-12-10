import type { Accessor, Setter } from 'solid-js'
import type { GitChangedFile, GitFileDiff } from '../lib/ipc'

export type ReviewGitDiffState =
  | { status: 'loading' }
  | { status: 'loaded'; diff: GitFileDiff | null }
  | { status: 'error'; message: string }

interface UseReviewGitActionsOpts {
  cwd: Accessor<string>
  setGitFiles: Setter<GitChangedFile[]>
  setGitDiffs: Setter<Record<string, ReviewGitDiffState>>
  onGitMutated?: () => void
}

export function useReviewGitActions(opts: UseReviewGitActionsOpts) {
  const refreshGitDiff = async (path: string) => {
    opts.setGitDiffs((prev) => ({ ...prev, [path]: { status: 'loading' } }))
    try {
      const diff = await window.openpi.git.getDiff(path, opts.cwd())
      opts.setGitDiffs((prev) => ({ ...prev, [path]: { status: 'loaded', diff } }))
    } catch (err) {
      opts.setGitDiffs((prev) => ({
        ...prev,
        [path]: { status: 'error', message: err instanceof Error ? err.message : String(err) },
      }))
    }
  }

  const refreshGitStatus = async () => {
    const status = await window.openpi.git.getStatus(opts.cwd())
    opts.setGitFiles(status?.files ?? [])
  }

  const handleStageFile = async (path: string) => {
    await window.openpi.git.stage(path)
    await refreshGitDiff(path)
    await refreshGitStatus()
    opts.onGitMutated?.()
  }

  const handleUnstageFile = async (path: string) => {
    await window.openpi.git.unstage(path)
    await refreshGitDiff(path)
    await refreshGitStatus()
    opts.onGitMutated?.()
  }

  const handleRevertFile = async (path: string) => {
    await window.openpi.git.discard(path)
    await refreshGitDiff(path)
    await refreshGitStatus()
    opts.onGitMutated?.()
  }

  const handleStageHunk = async (path: string, hunkPatch: string) => {
    await window.openpi.git.stageHunk({ path, hunkPatch, cwd: opts.cwd() })
    await Promise.all([refreshGitDiff(path), refreshGitStatus()])
    opts.onGitMutated?.()
  }

  const handleUnstageHunk = async (path: string, hunkPatch: string) => {
    await window.openpi.git.unstageHunk({ path, hunkPatch, cwd: opts.cwd() })
    await Promise.all([refreshGitDiff(path), refreshGitStatus()])
    opts.onGitMutated?.()
  }

  const handleRevertHunk = async (path: string, hunkPatch: string) => {
    await window.openpi.git.revertHunk({ path, hunkPatch, cwd: opts.cwd() })
    await Promise.all([refreshGitDiff(path), refreshGitStatus()])
    opts.onGitMutated?.()
  }

  return {
    handleStageFile,
    handleUnstageFile,
    handleRevertFile,
    handleStageHunk,
    handleUnstageHunk,
    handleRevertHunk,
  }
}
