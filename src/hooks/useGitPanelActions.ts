import type { Accessor, Setter } from 'solid-js'
import type { DiffScope } from '../components/git/DiffScopeSwitcher'
import type { GitChangedFile, GitFileDiff, GitStatusResult, GitSyncAction } from '../lib/ipc'

export interface UseGitPanelActionsOpts {
  cwd: Accessor<string | null | undefined>
  readOnly: Accessor<boolean>
  hideHeader: Accessor<boolean>
  isMounted: () => boolean
  status: Accessor<GitStatusResult | null>
  setStatus: Setter<GitStatusResult | null>
  setStatusLoaded: Setter<boolean>
  diffScope: Accessor<DiffScope>
  totalChanged: Accessor<number>
  commitMessage: Accessor<string>
  setCommitMessage: Setter<string>
  commitAmend: Accessor<boolean>
  setCommitAmend: Setter<boolean>
  commitSignoff: Accessor<boolean>
  setCommitSignoff: Setter<boolean>
  setCommitOptionsOpen: Setter<boolean>
  setIsCommitting: Setter<boolean>
  setIsGeneratingMsg: Setter<boolean>
  setCommitError: Setter<string | null>
  syncingAction: Accessor<GitSyncAction | null>
  setSyncingAction: Setter<GitSyncAction | null>
  setSyncMessage: Setter<string | null>
  setLoadingDiff: Setter<string | null>
  setConflictPath: Setter<string | null>
  onDiffOpen: (diff: GitFileDiff, files: GitChangedFile[], index: number) => void
  onSelectChangeFile?: (path: string) => void
  onGitMutated?: () => void
}

export function useGitPanelActions(opts: UseGitPanelActionsOpts) {
  const refreshStatus = async () => {
    try {
      const nextStatus = await window.openpi.git.getStatus(opts.cwd() ?? undefined)
      if (opts.isMounted()) {
        opts.setStatus(nextStatus)
        opts.setStatusLoaded(true)
      }
    } catch {
      if (opts.isMounted()) {
        opts.setStatus(null)
        opts.setStatusLoaded(true)
      }
    }
  }

  const handleFileClick = async (file: GitChangedFile) => {
    const current = opts.status()
    if (!current) {
      console.warn('[openpi:git] handleFileClick no status (path=%s)', file.path)
      return
    }
    if (file.status === 'U' && !opts.readOnly()) {
      opts.setConflictPath(file.path)
      return
    }
    if (opts.onSelectChangeFile) {
      opts.onSelectChangeFile(file.path)
      return
    }

    opts.setLoadingDiff(file.path)
    try {
      const scope = opts.hideHeader()
        ? file.staged
          ? 'staged'
          : 'unstaged'
        : opts.diffScope() === 'branch'
          ? 'branch'
          : opts.diffScope() === 'staged'
            ? 'staged'
            : 'unstaged'
      const diff = await window.openpi.git.getDiff(file.path, opts.cwd() ?? undefined, { scope })
      if (diff && opts.isMounted()) {
        const idx = current.files.indexOf(file)
        opts.onDiffOpen(diff, current.files, idx)
      }
    } catch (err) {
      console.warn(
        '[openpi:git] handleFileClick error (path=%s): %s',
        file.path,
        err instanceof Error ? err.message : String(err)
      )
    } finally {
      if (opts.isMounted()) opts.setLoadingDiff(null)
    }
  }

  const handleStageToggle = async (file: GitChangedFile, e: Event) => {
    e.stopPropagation()
    if (opts.readOnly()) return
    try {
      if (file.staged) await window.openpi.git.unstage(file.path)
      else await window.openpi.git.stage(file.path)
      await refreshStatus()
      opts.onGitMutated?.()
    } catch (err) {
      if (opts.isMounted()) opts.setCommitError(String(err))
    }
  }

  const handleStageAll = async () => {
    const current = opts.status()
    if (!current || opts.readOnly()) return
    for (const file of current.files.filter((f) => !f.staged && f.status !== 'U')) {
      await window.openpi.git.stage(file.path)
    }
    await refreshStatus()
    opts.onGitMutated?.()
  }

  const handleUnstageAll = async () => {
    const current = opts.status()
    if (!current || opts.readOnly()) return
    for (const file of current.files.filter((f) => f.staged)) {
      await window.openpi.git.unstage(file.path)
    }
    await refreshStatus()
    opts.onGitMutated?.()
  }

  const handleSync = async (action: GitSyncAction) => {
    const current = opts.status()
    if (!current || opts.syncingAction() || opts.readOnly()) return
    if (action !== 'fetch' && !current.upstream) {
      opts.setSyncMessage('Set an upstream before pulling or pushing.')
      return
    }
    if ((action === 'pull' || action === 'pull-rebase') && opts.totalChanged() > 0) {
      opts.setSyncMessage('Commit, stash, or discard local changes before pulling.')
      return
    }

    opts.setSyncingAction(action)
    opts.setSyncMessage(null)
    try {
      const result = await window.openpi.git.sync(action)
      if (!opts.isMounted() || !result) return
      opts.setSyncMessage(result.output)
      await refreshStatus()
      opts.onGitMutated?.()
    } catch (err) {
      if (opts.isMounted()) opts.setSyncMessage(String(err))
    } finally {
      if (opts.isMounted()) opts.setSyncingAction(null)
    }
  }

  const handleGenerateCommitMessage = async () => {
    if (opts.readOnly()) return
    opts.setIsGeneratingMsg(true)
    try {
      const result = await window.openpi.git.generateCommitMessage()
      if (result?.message) opts.setCommitMessage(result.message)
    } catch (err) {
      console.error('Failed to generate commit message:', err)
    } finally {
      opts.setIsGeneratingMsg(false)
    }
  }

  const handleCommit = async (push = false) => {
    const current = opts.status()
    const message = opts.commitMessage().trim()
    if (!current || !message || opts.readOnly()) return

    const staged = current.files.filter((f) => f.staged).map((f) => f.path)
    if (staged.length === 0) {
      opts.setCommitError('No staged changes. Check files to stage them.')
      return
    }

    opts.setIsCommitting(true)
    opts.setCommitError(null)
    try {
      await window.openpi.git.commit(staged, message, push, {
        amend: opts.commitAmend(),
        signoff: opts.commitSignoff(),
      })
      if (opts.isMounted()) {
        opts.setCommitMessage('')
        opts.setCommitOptionsOpen(false)
        opts.setCommitAmend(false)
        opts.setCommitSignoff(false)
        await refreshStatus()
        opts.onGitMutated?.()
      }
    } catch (err) {
      if (opts.isMounted()) opts.setCommitError(String(err))
    } finally {
      if (opts.isMounted()) opts.setIsCommitting(false)
    }
  }

  return {
    refreshStatus,
    handleFileClick,
    handleStageToggle,
    handleStageAll,
    handleUnstageAll,
    handleSync,
    handleGenerateCommitMessage,
    handleCommit,
  }
}
