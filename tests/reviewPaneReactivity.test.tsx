// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitChangedFile, GitFileDiff, GitStatusResult } from '../src/lib/ipc'
import type { ReviewSource } from '../src/components/review/ReviewPaneToolbar'

const pierreState = vi.hoisted(() => ({
  renderCalls: [] as Array<{ name: string; newContent: string }>,
  cleanUpCalls: 0,
}))

vi.mock('@pierre/diffs', () => ({
  parseDiffFromFile: (
    oldFile: { name: string; contents: string },
    newFile: { name: string; contents: string }
  ) => ({
    name: newFile.name,
    oldContent: oldFile.contents,
    newContent: newFile.contents,
  }),
  parsePatchFiles: () => [],
  FileDiff: class MockFileDiff {
    setOptions() {}
    setSelectedLines() {}
    render(opts: {
      fileDiff: { name: string; newContent: string }
      containerWrapper: HTMLElement
    }) {
      pierreState.renderCalls.push({
        name: opts.fileDiff.name,
        newContent: opts.fileDiff.newContent,
      })
      const el = document.createElement('div')
      el.className = 'mock-pierre-diff'
      el.textContent = opts.fileDiff.newContent
      opts.containerWrapper.replaceChildren(el)
    }
    cleanUp() {
      pierreState.cleanUpCalls += 1
    }
  },
}))

const { ReviewPane } = await import('../src/components/review/ReviewPane')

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

const noop = vi.fn(async () => {})
const emptyAgentReview = {
  changes: [],
  error: null,
  keep: noop,
  revert: noop,
  keepHunk: noop,
  revertHunk: noop,
  revertAll: noop,
  clear: noop,
}

function renderPane(
  opts: {
    cwd?: () => string
    source?: () => ReviewSource
    onSourceChange?: (s: ReviewSource) => void
    gitSyncVersion?: () => number
  } = {}
) {
  const cwd = opts.cwd ?? (() => '/tmp/repo')
  const source = opts.source ?? (() => 'git' as const)
  const onSourceChange = opts.onSourceChange ?? vi.fn()
  const gitSyncVersion = opts.gitSyncVersion ?? (() => undefined)
  return render(() => (
    <ReviewPane
      cwd={cwd()}
      source={source()}
      onSourceChange={onSourceChange}
      gitSyncVersion={gitSyncVersion()}
      agentReview={emptyAgentReview}
      comments={[]}
      onAddComment={vi.fn()}
      onRemoveComment={vi.fn()}
      fileContentFor={() => null}
      ensureFileContent={async () => null}
    />
  ))
}

function stubGit(git: Record<string, unknown>) {
  Object.defineProperty(window, 'openpi', { configurable: true, value: { git } })
}

beforeEach(() => {
  pierreState.renderCalls = []
  pierreState.cleanUpCalls = 0
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ReviewPane reactivity stability', () => {
  it('does not remount cards, re-fetch diffs, or re-render Pierre on identical onStatusChanged polls', async () => {
    const statusListeners = new Set<(status: GitStatusResult) => void>()
    const files: GitChangedFile[] = [
      { path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 },
    ]
    const getDiff = vi.fn(async (path: string) => makeDiff(path, 'v1'))
    stubGit({
      getStatus: vi.fn(async () => makeStatus(files)),
      getDiff,
      onStatusChanged: (cb: (status: GitStatusResult) => void) => {
        statusListeners.add(cb)
        return () => statusListeners.delete(cb)
      },
      onFileTreeChanged: () => () => undefined,
    })

    const { container } = renderPane()
    await vi.waitFor(() => {
      expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('v1')
    })
    const cardBefore = container.querySelector('.review-file-card')
    expect(getDiff).toHaveBeenCalledTimes(1)
    expect(pierreState.renderCalls).toHaveLength(1)

    for (let i = 0; i < 3; i += 1) {
      for (const cb of statusListeners) {
        cb(makeStatus([{ path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 }]))
      }
    }
    await Promise.resolve()
    await Promise.resolve()

    expect(container.querySelector('.review-file-card')).toBe(cardBefore)
    expect(container.textContent).not.toContain('Loading diff')
    expect(getDiff).toHaveBeenCalledTimes(1)
    expect(pierreState.renderCalls).toHaveLength(1)
    expect(pierreState.cleanUpCalls).toBe(0)
  })

  it('does not re-render file A when expanding and loading file B', async () => {
    const files: GitChangedFile[] = [
      { path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 },
      { path: 'src/b.ts', status: 'M', staged: false, added: 2, removed: 0 },
    ]
    const getDiff = vi.fn(async (path: string) => makeDiff(path, `content:${path}`))
    stubGit({
      getStatus: vi.fn(async () => makeStatus(files)),
      getDiff,
      onStatusChanged: () => () => undefined,
    })

    const { container } = renderPane()
    await vi.waitFor(() => {
      expect(pierreState.renderCalls).toEqual([
        { name: 'src/a.ts', newContent: 'content:src/a.ts' },
      ])
    })

    const rowB = container.querySelector<HTMLButtonElement>('[data-review-path="src/b.ts"] button')
    if (!rowB) throw new Error('expected row for src/b.ts')
    fireEvent.click(rowB)

    await vi.waitFor(() => {
      expect(pierreState.renderCalls).toHaveLength(2)
    })
    expect(pierreState.renderCalls).toEqual([
      { name: 'src/a.ts', newContent: 'content:src/a.ts' },
      { name: 'src/b.ts', newContent: 'content:src/b.ts' },
    ])
  })

  it('silently revalidates expanded diffs on file-tree change and gitSyncVersion without flashing Loading', async () => {
    vi.useFakeTimers()
    let treeListener: (() => void) | undefined
    let currentContent = 'v1'
    const files: GitChangedFile[] = [
      { path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 },
    ]
    const getDiff = vi.fn(async (path: string) => makeDiff(path, currentContent))
    stubGit({
      getStatus: vi.fn(async () => makeStatus(files)),
      getDiff,
      onStatusChanged: () => () => undefined,
      onFileTreeChanged: (cb: () => void) => {
        treeListener = cb
        return () => {
          treeListener = undefined
        }
      },
    })

    const [syncVersion, setSyncVersion] = createSignal(0)
    const [source, setSource] = createSignal<ReviewSource>('git')
    const { container } = renderPane({
      source,
      onSourceChange: setSource,
      gitSyncVersion: syncVersion,
    })

    await vi.waitFor(() => {
      expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('v1')
    })

    treeListener?.()
    await vi.advanceTimersByTimeAsync(450)
    expect(pierreState.renderCalls).toHaveLength(1)

    currentContent = 'v2'
    treeListener?.()
    await vi.advanceTimersByTimeAsync(450)
    expect(container.textContent).not.toContain('Loading diff')
    expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('v2')
    expect(pierreState.renderCalls).toHaveLength(2)

    currentContent = 'v3'
    setSyncVersion(1)
    await vi.waitFor(() => {
      expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('v3')
    })
    expect(container.textContent).not.toContain('Loading git changes')

    setSource('last-turn')
    setSource('git')
    await vi.waitFor(() => {
      expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('v3')
    })
    expect(container.textContent).not.toContain('Loading git changes')
  })

  it('drops stale in-flight getDiff responses after cwd changes', async () => {
    let resolveOldDiff: ((diff: GitFileDiff) => void) | undefined
    const getDiff = vi.fn((path: string, cwd?: string) => {
      if (cwd === '/tmp/repo-old') {
        return new Promise<GitFileDiff>((res) => {
          resolveOldDiff = res
        })
      }
      return Promise.resolve(makeDiff(path, 'from-new-repo'))
    })
    stubGit({
      getStatus: vi.fn(async () =>
        makeStatus([{ path: 'src/a.ts', status: 'M', staged: false, added: 1, removed: 1 }])
      ),
      getDiff,
      onStatusChanged: () => () => undefined,
    })

    const [cwd, setCwd] = createSignal('/tmp/repo-old')
    const { container } = renderPane({ cwd })

    await vi.waitFor(() => {
      expect(resolveOldDiff).toBeDefined()
    })
    setCwd('/tmp/repo-new')
    await vi.waitFor(() => {
      expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('from-new-repo')
    })

    resolveOldDiff?.(makeDiff('src/a.ts', 'stale-old-repo'))
    await Promise.resolve()
    await Promise.resolve()
    expect(container.querySelector('.mock-pierre-diff')?.textContent).toBe('from-new-repo')
  })
})
