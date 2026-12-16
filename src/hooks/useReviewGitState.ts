import { type Accessor, createSignal, createTrackedEffect, untrack } from 'solid-js'
import {
  changedGitPaths,
  type GitDiffState,
  type ReviewSource,
  sameGitChangedFiles,
  sameGitFileDiff,
} from '../components/review/reviewCardHelpers'
import type { GitChangedFile } from '../lib/ipc'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'

const FILE_TREE_REVALIDATE_DEBOUNCE_MS = 400

export interface UseReviewGitStateOptions {
  cwd: Accessor<string>
  source: Accessor<ReviewSource>
  gitSyncVersion: Accessor<number | undefined>
  expandedPaths: Accessor<ReadonlySet<string>>
}

export interface ReviewGitStateController {
  gitFiles: Accessor<GitChangedFile[]>
  gitDiffs: Accessor<Record<string, GitDiffState>>
  gitLoading: Accessor<boolean>
  gitError: Accessor<string | null>
  ensureGitDiff: (path: string) => void
  refreshGitDiff: (path: string) => Promise<void>
  refreshGitStatus: () => Promise<void>
}

export function useReviewGitState(opts: UseReviewGitStateOptions): ReviewGitStateController {
  const [gitFiles, setGitFiles] = createSignal<GitChangedFile[]>([])
  const [gitDiffs, setGitDiffs] = createSignal<Record<string, GitDiffState>>({})
  const [gitLoading, setGitLoading] = createSignal(false)
  const [gitError, setGitError] = createSignal<string | null>(null)

  let cwdGeneration = 0
  let loadedCwd: string | null = null
  const inFlightPaths = new Set<string>()
  const dirtyPaths = new Set<string>()
  let fileTreeTimer: ReturnType<typeof setTimeout> | null = null

  const clearFileTreeTimer = () => {
    if (fileTreeTimer !== null) {
      clearTimeout(fileTreeTimer)
      fileTreeTimer = null
    }
  }

  const pruneDiffs = (shouldDrop: (path: string) => boolean) => {
    setGitDiffs((prev) => {
      let changed = false
      const next: Record<string, GitDiffState> = {}
      for (const [key, value] of Object.entries(prev)) {
        if (shouldDrop(key)) {
          changed = true
        } else {
          next[key] = value
        }
      }
      return changed ? next : prev
    })
  }

  const fetchDiff = async (path: string, mode: 'ensure' | 'revalidate'): Promise<void> => {
    const cwd = untrack(opts.cwd)
    if (!cwd || untrack(opts.source) !== 'git') return
    const gen = cwdGeneration
    const existing = untrack(gitDiffs)[path]

    if (mode === 'ensure') {
      if ((existing && existing.status !== 'error') || inFlightPaths.has(path)) return
    } else if (inFlightPaths.has(path)) {
      dirtyPaths.add(path)
      return
    }

    if (!existing || existing.status === 'error') {
      setGitDiffs((prev) => ({ ...prev, [path]: { status: 'loading' } }))
    }

    inFlightPaths.add(path)
    try {
      const diff = await window.openpi.git.getDiff(path, cwd)
      if (gen !== cwdGeneration) return
      setGitDiffs((prev) => {
        const current = prev[path]
        if (current?.status === 'loaded' && sameGitFileDiff(current.diff, diff)) return prev
        return { ...prev, [path]: { status: 'loaded', diff } }
      })
    } catch (err) {
      if (gen !== cwdGeneration) return
      const current = untrack(gitDiffs)[path]
      if (mode === 'revalidate' && current?.status === 'loaded') return
      setGitDiffs((prev) => ({
        ...prev,
        [path]: {
          status: 'error',
          message: err instanceof Error ? err.message : String(err),
        },
      }))
    } finally {
      if (gen === cwdGeneration) {
        inFlightPaths.delete(path)
        if (dirtyPaths.delete(path)) {
          if (untrack(opts.expandedPaths).has(path)) {
            void fetchDiff(path, 'revalidate')
          } else {
            pruneDiffs((key) => key === path)
          }
        }
      }
    }
  }

  const applyStatusFiles = (nextFiles: GitChangedFile[], revalidateAllExpanded: boolean) => {
    const prevFiles = untrack(gitFiles)
    const filesEqual = sameGitChangedFiles(prevFiles, nextFiles)
    if (filesEqual && !revalidateAllExpanded) return

    const nextPathSet = new Set(nextFiles.map((file) => file.path))
    const changed = revalidateAllExpanded ? nextPathSet : changedGitPaths(prevFiles, nextFiles)

    if (!filesEqual) setGitFiles(nextFiles)

    const expanded = untrack(opts.expandedPaths)
    pruneDiffs((path) => !nextPathSet.has(path) || (changed.has(path) && !expanded.has(path)))

    for (const path of expanded) {
      if (nextPathSet.has(path) && changed.has(path)) {
        void fetchDiff(path, 'revalidate')
      }
    }
  }

  // Reset cached git state whenever the active workspace changes.
  createTrackedEffect(() => {
    void opts.cwd()
    cwdGeneration += 1
    loadedCwd = null
    inFlightPaths.clear()
    dirtyPaths.clear()
    clearFileTreeTimer()
    setGitFiles([])
    setGitDiffs({})
    setGitError(null)
    setGitLoading(false)
  })

  // Subscribe to git status + local file-tree events while viewing Git changes.
  createTrackedEffect(() => {
    const source = opts.source()
    const cwd = opts.cwd()
    if (source !== 'git' || !cwd) return
    const gen = cwdGeneration
    let active = true
    const needsInitialLoad = loadedCwd !== cwd

    if (needsInitialLoad) {
      setGitLoading(true)
      setGitError(null)
    }

    window.openpi.git
      .getStatus(cwd)
      .then((status) => {
        if (!active || gen !== cwdGeneration) return
        loadedCwd = cwd
        applyStatusFiles(status?.files ?? [], !needsInitialLoad)
      })
      .catch((err) => {
        if (active && gen === cwdGeneration) {
          setGitError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (active && gen === cwdGeneration) setGitLoading(false)
      })

    const isRemote = isRemoteWorkspaceKey(cwd)
    const unsubStatus = window.openpi.git.onStatusChanged?.((status) => {
      if (!active || gen !== cwdGeneration) return
      loadedCwd = cwd
      applyStatusFiles(status?.files ?? [], isRemote)
    })

    const unsubTree = isRemote
      ? undefined
      : window.openpi.git.onFileTreeChanged?.(() => {
          clearFileTreeTimer()
          fileTreeTimer = setTimeout(() => {
            fileTreeTimer = null
            if (!active || gen !== cwdGeneration || untrack(opts.source) !== 'git') return
            const expanded = untrack(opts.expandedPaths)
            const currentPaths = new Set(untrack(gitFiles).map((file) => file.path))
            pruneDiffs((path) => !expanded.has(path))
            for (const path of expanded) {
              if (currentPaths.has(path)) void fetchDiff(path, 'revalidate')
            }
          }, FILE_TREE_REVALIDATE_DEBOUNCE_MS)
        })

    return () => {
      active = false
      clearFileTreeTimer()
      unsubStatus?.()
      unsubTree?.()
    }
  })

  // Silently sync after explicit git mutations from the Changes rail without flashing gitLoading.
  createTrackedEffect(() => {
    const version = opts.gitSyncVersion() ?? 0
    if (version <= 0) return
    const cwd = untrack(opts.cwd)
    if (!cwd || untrack(opts.source) !== 'git') return
    const gen = cwdGeneration
    let active = true
    window.openpi.git
      .getStatus(cwd)
      .then((status) => {
        if (!active || gen !== cwdGeneration) return
        loadedCwd = cwd
        applyStatusFiles(status?.files ?? [], true)
      })
      .catch((err) => {
        if (active && gen === cwdGeneration) {
          setGitError(err instanceof Error ? err.message : String(err))
        }
      })
    return () => {
      active = false
    }
  })

  const refreshGitStatus = async (): Promise<void> => {
    const cwd = untrack(opts.cwd)
    if (!cwd) return
    const gen = cwdGeneration
    const status = await window.openpi.git.getStatus(cwd)
    if (gen !== cwdGeneration) return
    loadedCwd = cwd
    applyStatusFiles(status?.files ?? [], false)
  }

  return {
    gitFiles,
    gitDiffs,
    gitLoading,
    gitError,
    ensureGitDiff: (path: string) => {
      void fetchDiff(path, 'ensure')
    },
    refreshGitDiff: (path: string) => fetchDiff(path, 'revalidate'),
    refreshGitStatus,
  }
}
