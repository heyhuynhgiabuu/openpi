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

afterEach(() => {
  resetReviewSeenStore()
  flush()
  document.body.innerHTML = ''
})

describe('ReviewPane since-last-seen UI', () => {
  it('shows New/Updated badges, supports Mark seen / Unreviewed filter / Mark all seen, and avoids nested buttons', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const [changes, setChanges] = createSignal<AgentReviewChange[]>([
      makeChange('c1', 'src/one.ts', 'diff-1'),
      makeChange('c2', 'src/two.ts', 'diff-2'),
    ])

    const dispose = render(
      () => (
        <ReviewPane
          cwd="/repo"
          source="last-turn"
          onSourceChange={() => {}}
          agentReview={{
            get changes() {
              return changes()
            },
            error: null,
            keep: async () => {},
            revert: async () => {},
            keepHunk: async () => {},
            revertHunk: async () => {},
            revertAll: async () => {},
            clear: async () => {},
          }}
          comments={[]}
          onAddComment={() => {}}
          onRemoveComment={() => {}}
          fileContentFor={() => null}
          ensureFileContent={async () => null}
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
    const unreviewedBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Unreviewed (2)')
    )
    expect(unreviewedBtn).toBeDefined()
    unreviewedBtn?.click()
    flush()

    // Mark first file seen -> disappears from Unreviewed list.
    const firstMarkSeen = host.querySelector<HTMLButtonElement>('.review-seen-btn')
    firstMarkSeen?.click()
    flush()
    expect(host.querySelectorAll('[data-review-path]')).toHaveLength(1)
    expect(host.querySelector('[data-review-path]')?.getAttribute('data-review-path')).toBe(
      'src/two.ts'
    )

    // Mark all seen -> empty filtered banner with Show all button.
    const markAllBtn = [...host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Mark all seen'
    )
    markAllBtn?.click()
    flush()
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

    const host = document.createElement('div')
    document.body.appendChild(host)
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
          agentReview={{
            changes: [makeChange('c1', 'src/one.ts', 'diff-1')],
            error: null,
            keep: async () => {},
            revert: async () => {},
            keepHunk: async () => {},
            revertHunk: async () => {},
            revertAll: async () => {},
            clear: async () => {},
          }}
          comments={[]}
          onAddComment={() => {}}
          onRemoveComment={() => {}}
          fileContentFor={() => null}
          ensureFileContent={async () => null}
        />
      ),
      host
    )

    try {
      // Enable Unreviewed filter while still on last-turn.
      const unreviewedBtn = [...host.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Unreviewed')
      )
      unreviewedBtn?.click()
      flush()

      // Clicking a seen git file switches to 'git' and starts async getStatus.
      setRequested({ path: 'src/seen.ts', nonce: 1 })
      flush()
      expect(source()).toBe('git')

      resolveStatus?.({
        branch: 'main',
        upstream: null,
        ahead: 0,
        behind: 0,
        isDetached: false,
        hasConflicts: false,
        operation: 'none',
        stashCount: 0,
        totalAdded: 2,
        totalRemoved: 1,
        files: [gitFile],
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      flush()
      await new Promise((resolve) => setTimeout(resolve, 0))
      flush()

      // Deferred pendingFocusPath resolution must reveal the seen file card.
      expect(host.querySelector('[data-review-path="src/seen.ts"]')).not.toBeNull()
    } finally {
      dispose()
      Object.defineProperty(window, 'openpi', { configurable: true, value: prevOpenpi })
    }
  })
})
