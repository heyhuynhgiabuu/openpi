import { createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReviewPane } from '../src/components/review/ReviewPane'
import type { AgentReviewChange, GitStatusResult } from '../src/lib/ipc'
import {
  computeReviewItemFingerprint,
  markReviewPathSeen,
  resetReviewSeenStore,
} from '../src/lib/reviewSeenState'

vi.mock('../src/components/review/reviewDiffRenderers', () => ({
  AgentDiffRenderer: () => document.createElement('div'),
  GitDiffRenderer: () => document.createElement('div'),
}))

function makeChange(id: string, path: string, diff: string): AgentReviewChange {
  return {
    id,
    path,
    toolCallId: `call-${id}`,
    toolName: 'edit',
    status: 'modified',
    createdAt: 1,
    diff,
    beforeContent: 'a',
    afterContent: 'b',
    totalAdded: 1,
    totalRemoved: 1,
    truncated: false,
    hunks: [],
  }
}

const noop = () => {}
const noopAsync = async () => {}
const mountHost = () => document.body.appendChild(document.createElement('div'))

function emptyAgentReview(changes: () => AgentReviewChange[] = () => []) {
  return {
    get changes() {
      return changes()
    },
    error: null,
    keep: noopAsync,
    revert: noopAsync,
    keepHunk: noopAsync,
    revertHunk: noopAsync,
    revertAll: noopAsync,
    clear: noopAsync,
  }
}

function makeGitStatus(files: GitStatusResult['files']): GitStatusResult {
  const totalAdded = files.reduce((s, f) => s + f.added, 0)
  const totalRemoved = files.reduce((s, f) => s + f.removed, 0)
  return {
    branch: 'main',
    upstream: null,
    ahead: 0,
    behind: 0,
    isDetached: false,
    hasConflicts: false,
    operation: 'none',
    stashCount: 0,
    totalAdded,
    totalRemoved,
    files,
  }
}

const baseCommentProps = {
  comments: [],
  onAddComment: noop,
  onRemoveComment: noop,
  fileContentFor: () => null,
  ensureFileContent: async () => null,
}

const clickButton = (host: HTMLElement, match: string) => {
  ;[...host.querySelectorAll('button')].find((b) => b.textContent?.includes(match))?.click()
  flush()
}

const settle = () => new Promise<void>((r) => setTimeout(r, 0)).then(flush)

afterEach(() => {
  resetReviewSeenStore()
  flush()
  document.body.innerHTML = ''
})

describe('ReviewPane since-last-seen UI', () => {
  it('shows New/Updated badges, supports Mark seen / Unreviewed filter / Mark all seen, and avoids nested buttons', () => {
    const host = mountHost()
    const [changes, setChanges] = createSignal([
      makeChange('c1', 'src/one.ts', 'diff-1'),
      makeChange('c2', 'src/two.ts', 'diff-2'),
    ])

    const dispose = render(
      () => (
        <ReviewPane
          cwd="/repo"
          source="last-turn"
          onSourceChange={() => {}}
          agentReview={emptyAgentReview(changes)}
          {...baseCommentProps}
        />
      ),
      host
    )

    // No button nested inside another button (valid HTML).
    expect(host.querySelectorAll('button button')).toHaveLength(0)

    // Both files start as New.
    const badges = [...host.querySelectorAll('.review-seen-badge')].map((el) => el.textContent)
    expect(badges).toEqual(['New', 'New'])

    // Toggle Unreviewed filter ON.
    clickButton(host, 'Unreviewed (2)')

    // Mark first file seen -> disappears from Unreviewed list.
    host.querySelector<HTMLButtonElement>('.review-seen-btn')?.click()
    flush()
    expect(host.querySelectorAll('[data-review-path]')).toHaveLength(1)
    expect(host.querySelector('[data-review-path]')?.getAttribute('data-review-path')).toBe(
      'src/two.ts'
    )

    // Mark all seen -> empty filtered banner with Show all button.
    clickButton(host, 'Mark all seen')
    expect(host.textContent).toContain('All changes marked seen')

    // Updating src/one.ts flips it back to Updated and brings it into Unreviewed!
    setChanges([
      makeChange('c1', 'src/one.ts', 'diff-1-v2'),
      makeChange('c2', 'src/two.ts', 'diff-2'),
    ])
    flush()
    expect(host.querySelectorAll('[data-review-path]')).toHaveLength(1)
    expect(host.querySelector('.review-seen-badge')?.textContent).toBe('Updated')

    dispose()
  })

  it('reveals a seen git file clicked from Changes rail even when switching from last-turn triggers async git load', async () => {
    const gitFile = {
      path: 'src/seen.ts',
      status: 'M' as const,
      staged: false,
      added: 2,
      removed: 1,
    }
    markReviewPathSeen(
      '/repo',
      'git',
      gitFile.path,
      computeReviewItemFingerprint(
        {
          id: 'git:src/seen.ts',
          path: gitFile.path,
          statusLabel: 'Modified',
          added: 2,
          removed: 1,
          kind: 'git',
          gitFile,
        },
        null
      )
    )
    flush()

    let resolveStatus: ((res: GitStatusResult) => void) | undefined
    const getStatus = vi.fn(
      () =>
        new Promise<GitStatusResult>((resolve) => {
          resolveStatus = resolve
        })
    )
    const prevOpenpi = window.openpi
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus,
          getDiff: vi.fn(async () => null),
          onStatusChanged: vi.fn(() => () => {}),
        },
      },
    })

    const host = mountHost()
    const [source, setSource] = createSignal<'git' | 'last-turn'>('last-turn')
    const [requested, setRequested] = createSignal<{ path: string; nonce: number } | null>(null)

    const dispose = render(
      () => (
        <ReviewPane
          cwd="/repo"
          source={source()}
          onSourceChange={setSource}
          requestedGitSelection={requested()}
          onConsumeRequestedGitSelection={() => setRequested(null)}
          agentReview={emptyAgentReview(() => [makeChange('c1', 'src/one.ts', 'diff-1')])}
          {...baseCommentProps}
        />
      ),
      host
    )

    try {
      // Enable Unreviewed filter while still on last-turn.
      clickButton(host, 'Unreviewed')

      // Clicking a seen git file switches to 'git' and starts async getStatus.
      setRequested({ path: 'src/seen.ts', nonce: 1 })
      flush()
      expect(source()).toBe('git')

      resolveStatus?.(makeGitStatus([gitFile]))
      await settle()

      // Deferred pendingFocusPath resolution must reveal the seen file card.
      expect(host.querySelector('[data-review-path="src/seen.ts"]')).not.toBeNull()
    } finally {
      dispose()
      Object.defineProperty(window, 'openpi', { configurable: true, value: prevOpenpi })
    }
  })

  it('reloads pruned diff for a collapsed seen git file so same-line-count edits flip to Updated', async () => {
    const gitFiles = [
      { path: 'src/first.ts', status: 'M' as const, staged: false, added: 1, removed: 1 },
      { path: 'src/collapsed.ts', status: 'M' as const, staged: false, added: 1, removed: 1 },
    ]
    let collapsedPatch = '@@ -1 +1 @@\n-old\n+new-v1\n'
    let onStatusCb: (() => void) | undefined
    const getDiff = vi.fn(async (p: string) => ({
      path: p,
      status: 'M' as const,
      staged: false,
      rawPatch: p === 'src/collapsed.ts' ? collapsedPatch : '@@ -1 +1 @@\n-a\n+b\n',
      oldContent: '',
      newContent: '',
      isBinary: false,
    }))
    const prevOpenpi = window.openpi
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () => makeGitStatus(gitFiles)),
          getDiff,
          onStatusChanged: vi.fn((cb: () => void) => {
            onStatusCb = cb
            return () => {}
          }),
        },
      },
    })
    const host = mountHost()
    const [syncVer, setSyncVer] = createSignal(0)
    const dispose = render(
      () => (
        <ReviewPane
          cwd="/repo"
          source="git"
          onSourceChange={() => {}}
          gitSyncVersion={syncVer()}
          agentReview={emptyAgentReview()}
          {...baseCommentProps}
        />
      ),
      host
    )
    try {
      await settle()
      clickButton(host, 'Mark all seen')
      await settle()
      clickButton(host, 'Unreviewed')
      expect(host.querySelectorAll('[data-review-path]')).toHaveLength(0)

      collapsedPatch = '@@ -1 +1 @@\n-old\n+new-v2\n'
      setSyncVer(1)
      onStatusCb?.()
      await settle()

      const updatedCard = host.querySelector('[data-review-path="src/collapsed.ts"]')
      expect(updatedCard).not.toBeNull()
      expect(updatedCard?.querySelector('.review-seen-badge')?.textContent).toBe('Updated')
    } finally {
      dispose()
      Object.defineProperty(window, 'openpi', { configurable: true, value: prevOpenpi })
    }
  })
})
