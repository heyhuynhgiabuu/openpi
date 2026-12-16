// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useReviewGitState } from '../src/hooks/useReviewGitState'
import type { GitChangedFile, GitFileDiff, GitStatusResult } from '../src/lib/ipc'

function makeStatus(files: GitChangedFile[]): GitStatusResult {
  return {
    branch: 'main',
    upstream: null,
    ahead: 0,
    behind: 0,
    isDetached: false,
    hasConflicts: false,
    operation: 'none',
    stashCount: 0,
    totalAdded: 0,
    totalRemoved: 0,
    files,
  }
}

function makeDiff(path: string, newContent: string): GitFileDiff {
  return {
    path,
    rawPatch: `@@ -1 +1 @@\n-old\n+${newContent}`,
    oldContent: 'old',
    newContent,
    totalAdded: 1,
    totalRemoved: 1,
    isNew: false,
    isDeleted: false,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('useReviewGitState Greptile P1 regressions', () => {
  it('silently revalidates expanded remote diffs and prunes collapsed remote diffs on identical status polls', async () => {
    let statusCb: ((status: GitStatusResult) => void) | undefined
    let contentA = 'v1'
    let contentB = 'b1'
    const files: GitChangedFile[] = [
      { path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 },
      { path: 'src/b.ts', status: 'M', staged: false, added: 1, removed: 1 },
    ]
    const getDiff = vi.fn(async (path: string) =>
      makeDiff(path, path === 'src/a.ts' ? contentA : contentB)
    )
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () => makeStatus(files)),
          getDiff,
          onStatusChanged: (cb: (status: GitStatusResult) => void) => {
            statusCb = cb
            return () => {
              statusCb = undefined
            }
          },
        },
      },
    })

    let dispose!: () => void
    let state!: ReturnType<typeof useReviewGitState>
    let setExpanded!: (next: Set<string>) => void

    createRoot((d) => {
      dispose = d
      const [expanded, setExp] = createSignal(new Set(['src/a.ts', 'src/b.ts']))
      setExpanded = setExp
      state = useReviewGitState({
        cwd: () => 'ssh://devbox/%2Fsrv%2Fapp',
        source: () => 'git',
        gitSyncVersion: () => 0,
        expandedPaths: expanded,
      })
    })

    await vi.waitFor(() => expect(state.gitFiles()).toHaveLength(2))
    state.ensureGitDiff('src/a.ts')
    state.ensureGitDiff('src/b.ts')
    await vi.waitFor(() => {
      expect(state.gitDiffs()['src/a.ts']?.status).toBe('loaded')
      expect(state.gitDiffs()['src/b.ts']?.status).toBe('loaded')
    })

    // Collapse src/b.ts and mutate both files in-place with identical line counts.
    setExpanded(new Set(['src/a.ts']))
    flush()
    const prevFilesRef = state.gitFiles()
    contentA = 'v2'
    contentB = 'b2'

    statusCb?.(
      makeStatus([
        { path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 },
        { path: 'src/b.ts', status: 'M', staged: false, added: 1, removed: 1 },
      ])
    )
    flush()

    // gitFiles keeps same array reference (no card remount), src/a.ts updates silently, src/b.ts is pruned.
    expect(state.gitFiles()).toBe(prevFilesRef)
    expect(state.gitDiffs()['src/a.ts']?.status).toBe('loaded')
    expect(state.gitDiffs()['src/b.ts']).toBeUndefined()
    await vi.waitFor(() => {
      const aState = state.gitDiffs()['src/a.ts']
      expect(aState?.status === 'loaded' && aState.diff?.newContent).toBe('v2')
    })

    // Re-expanding src/b.ts fetches fresh content b2.
    setExpanded(new Set(['src/a.ts', 'src/b.ts']))
    state.ensureGitDiff('src/b.ts')
    await vi.waitFor(() => {
      const bState = state.gitDiffs()['src/b.ts']
      expect(bState?.status === 'loaded' && bState.diff?.newContent).toBe('b2')
    })
    dispose()
  })

  it('evicts stale cached diff when a dirty in-flight request settles after collapse', async () => {
    let resolveFirst: ((diff: GitFileDiff) => void) | undefined
    let callCount = 0
    const getDiff = vi.fn((path: string) => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<GitFileDiff>((res) => {
          resolveFirst = res
        })
      }
      return Promise.resolve(makeDiff(path, 'fresh-v2'))
    })
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () =>
            makeStatus([{ path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 }])
          ),
          getDiff,
          onStatusChanged: () => () => undefined,
        },
      },
    })

    let dispose!: () => void
    let state!: ReturnType<typeof useReviewGitState>
    let setExpanded!: (next: Set<string>) => void

    createRoot((d) => {
      dispose = d
      const [expanded, setExp] = createSignal(new Set(['src/a.ts']))
      setExpanded = setExp
      state = useReviewGitState({
        cwd: () => '/tmp/repo',
        source: () => 'git',
        gitSyncVersion: () => 0,
        expandedPaths: expanded,
      })
    })

    await vi.waitFor(() => expect(state.gitFiles()).toHaveLength(1))
    state.ensureGitDiff('src/a.ts')
    expect(resolveFirst).toBeDefined()

    // Mark in-flight request dirty, then collapse before it settles.
    void state.refreshGitDiff('src/a.ts')
    setExpanded(new Set())
    resolveFirst?.(makeDiff('src/a.ts', 'stale-v1'))

    await vi.waitFor(() => {
      expect(state.gitDiffs()['src/a.ts']).toBeUndefined()
    })

    // Reopening fetches fresh-v2.
    setExpanded(new Set(['src/a.ts']))
    state.ensureGitDiff('src/a.ts')
    await vi.waitFor(() => {
      const aState = state.gitDiffs()['src/a.ts']
      expect(aState?.status === 'loaded' && aState.diff?.newContent).toBe('fresh-v2')
    })
    dispose()
  })
})
