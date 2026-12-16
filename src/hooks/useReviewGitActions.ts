import type { Accessor } from 'solid-js'
import type { GitDiffState } from '../components/review/reviewCardHelpers'

export type ReviewGitDiffState = GitDiffState

interface UseReviewGitActionsOpts {
  cwd: Accessor<string>
  refreshGitDiff: (path: string) => Promise<void>
  refreshGitStatus: () => Promise<void>
  onGitMutated?: () => void
}

export function useReviewGitActions(opts: UseReviewGitActionsOpts) {
  const handleStageFile = async (path: string) => {
    await window.openpi.git.stage(path)
    await opts.refreshGitDiff(path)
    await opts.refreshGitStatus()
    opts.onGitMutated?.()
  }

  const handleUnstageFile = async (path: string) => {
    await window.openpi.git.unstage(path)
    await opts.refreshGitDiff(path)
    await opts.refreshGitStatus()
    opts.onGitMutated?.()
  }

  const handleRevertFile = async (path: string) => {
    await window.openpi.git.discard(path)
    await opts.refreshGitDiff(path)
    await opts.refreshGitStatus()
    opts.onGitMutated?.()
  }

  const handleStageHunk = async (path: string, hunkPatch: string) => {
    await window.openpi.git.stageHunk({ path, hunkPatch, cwd: opts.cwd() })
    await Promise.all([opts.refreshGitDiff(path), opts.refreshGitStatus()])
    opts.onGitMutated?.()
  }

  const handleUnstageHunk = async (path: string, hunkPatch: string) => {
    await window.openpi.git.unstageHunk({ path, hunkPatch, cwd: opts.cwd() })
    await Promise.all([opts.refreshGitDiff(path), opts.refreshGitStatus()])
    opts.onGitMutated?.()
  }

  const handleRevertHunk = async (path: string, hunkPatch: string) => {
    await window.openpi.git.revertHunk({ path, hunkPatch, cwd: opts.cwd() })
    await Promise.all([opts.refreshGitDiff(path), opts.refreshGitStatus()])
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
