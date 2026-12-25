// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush, untrack } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useComposerTextareaKeyboard } from '../src/components/composer/useComposerTextareaKeyboard'
import { MobileDiffReview } from '../src/components/mobile/MobileDiffReview'
import { buildGitReviewItems } from '../src/components/review/reviewCardHelpers'
import { computeReviewItemFingerprint, markReviewPathSeen } from '../src/lib/reviewSeenState'

vi.mock('../src/components/review/ReviewFileCard', () => ({
  ReviewFileCard: (props: {
    item: { path: string }
    diffStyle: string
    expanded: boolean
    seenStatus?: string
  }) => {
    const mountedPath = untrack(() => props.item.path)
    return (
      <div
        data-testid="review-card"
        data-mounted-path={mountedPath}
        data-path={props.item.path}
        data-diff-style={props.diffStyle}
        data-expanded={String(props.expanded)}
        data-seen={props.seenStatus ?? ''}
      >
        {props.item.path}
      </div>
    )
  },
}))

const originalOpenPi = Object.getOwnPropertyDescriptor(window, 'openpi')

afterEach(() => {
  cleanup()
  if (originalOpenPi) Object.defineProperty(window, 'openpi', originalOpenPi)
  else Reflect.deleteProperty(window, 'openpi')
  vi.restoreAllMocks()
})

const emptyAgentReview = {
  changes: [],
  error: null,
  keep: async () => {},
  revert: async () => {},
  keepHunk: async () => {},
  revertHunk: async () => {},
  clear: async () => {},
  revertAll: async () => {},
}

describe('MobileDiffReview unified-only contract', () => {
  it('forces unified diff, expands only one file, supports Prev/Next, file sheet, and Mark Seen', async () => {
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () => ({
            branch: 'main',
            files: [
              { path: 'a.ts', status: 'modified', staged: false, additions: 3, deletions: 1 },
              { path: 'b.ts', status: 'modified', staged: false, additions: 1, deletions: 0 },
            ],
          })),
          getDiff: vi.fn(async () => null),
        },
        getReviewSeen: vi.fn(async () => ({})),
        setReviewSeen: vi.fn(async () => undefined),
        clearReviewSeen: vi.fn(async () => undefined),
        onFileTreeChanged: () => () => {},
      },
    })
    render(() => (
      <MobileDiffReview
        cwd="/repo"
        agentReview={emptyAgentReview}
        comments={[]}
        onAddComment={() => {}}
        onRemoveComment={() => {}}
        fileContentFor={() => null}
        ensureFileContent={async () => null}
        onBack={() => {}}
      />
    ))
    await vi.waitFor(() => expect(screen.getByTestId('review-card')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Split' })).toBeNull()
    expect(screen.getAllByTestId('review-card')).toHaveLength(1)
    expect(screen.getByTestId('review-card').getAttribute('data-diff-style')).toBe('unified')
    expect(screen.getByTestId('review-card').getAttribute('data-path')).toBe('a.ts')

    fireEvent.click(screen.getByRole('button', { name: 'Next file' }))
    flush()
    expect(screen.getByTestId('review-card').getAttribute('data-path')).toBe('b.ts')
    // Keyed <For> remounts ReviewFileCard so mount-captured filePath matches the active file.
    expect(screen.getByTestId('review-card').getAttribute('data-mounted-path')).toBe('b.ts')

    fireEvent.click(screen.getByRole('button', { name: 'Mark Seen' }))
    flush()
    expect(screen.getByRole('button', { name: 'Seen' })).toBeTruthy()
  })

  it('re-checks seen files via ensureGitDiff and does not reset Unseen filter when initialPath is set', async () => {
    const getDiff = vi.fn(async (p: string) => ({
      path: p,
      oldContent: 'old',
      newContent: 'new-updated',
      patch: '@@ -1 +1 @@\n-old\n+new-updated',
      binary: false,
    }))
    const fileA = {
      path: 'a.ts',
      status: 'M' as const,
      staged: false,
      added: 1,
      removed: 1,
    }
    const [itemA] = buildGitReviewItems([fileA])
    if (itemA) {
      markReviewPathSeen('/repo-seen', 'git', 'a.ts', {
        ...computeReviewItemFingerprint(itemA, null),
        diffHash: 'stale-hash',
      })
    }
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () => ({
            branch: 'main',
            files: [
              fileA,
              { path: 'b.ts', status: 'modified', staged: false, additions: 1, deletions: 1 },
            ],
          })),
          getDiff,
        },
        getReviewSeen: vi.fn(async () => ({})),
        setReviewSeen: vi.fn(async () => undefined),
        clearReviewSeen: vi.fn(async () => undefined),
        onFileTreeChanged: () => () => {},
      },
    })
    render(() => (
      <MobileDiffReview
        cwd="/repo-seen"
        initialPath="b.ts"
        agentReview={emptyAgentReview}
        comments={[]}
        onAddComment={() => {}}
        onRemoveComment={() => {}}
        fileContentFor={() => null}
        ensureFileContent={async () => null}
        onBack={() => {}}
      />
    ))
    await vi.waitFor(() => expect(getDiff).toHaveBeenCalledWith('a.ts', '/repo-seen'))
    const unseenBtn = screen.getByRole('button', { name: /^Unseen/ })
    fireEvent.click(unseenBtn)
    flush()
    expect(unseenBtn.getAttribute('aria-pressed')).toBe('true')
  })

  it('preserves initialPath across async gitStatus resolution instead of falling back to first file', async () => {
    let resolveStatus: ((v: unknown) => void) | undefined
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(() => new Promise((r) => (resolveStatus = r))),
          getDiff: vi.fn(async () => null),
        },
        getReviewSeen: vi.fn(async () => ({})),
        setReviewSeen: vi.fn(async () => undefined),
        clearReviewSeen: vi.fn(async () => undefined),
        onFileTreeChanged: () => () => {},
      },
    })
    render(() => (
      <MobileDiffReview
        cwd="/repo"
        initialPath="b.ts"
        agentReview={emptyAgentReview}
        comments={[]}
        onAddComment={() => {}}
        onRemoveComment={() => {}}
        fileContentFor={() => null}
        ensureFileContent={async () => null}
        onBack={() => {}}
      />
    ))
    resolveStatus?.({
      branch: 'main',
      files: [
        { path: 'a.ts', status: 'modified', staged: false, additions: 1, deletions: 0 },
        { path: 'b.ts', status: 'modified', staged: false, additions: 2, deletions: 0 },
      ],
    })
    await vi.waitFor(() =>
      expect(screen.getByTestId('review-card').getAttribute('data-path')).toBe('b.ts')
    )
  })
})

describe('useComposerTextareaKeyboard IME safety', () => {
  it('ignores Enter during IME composition (isComposing and keyCode 229) across all modes', () => {
    const handleSend = vi.fn()
    const onShellSend = vi.fn()
    const applySlashCommand = vi.fn()
    const applySkill = vi.fn()
    const applyFileMention = vi.fn()
    const base = {
      shellMode: () => false,
      setShellMode: vi.fn(),
      onShellSend,
      isStreaming: () => false,
      input: () => 'xin chao',
      promptHistoryLength: () => 0,
      fileMentionOpen: () => false,
      fileMentionResults: () => [],
      fileMentionActiveIdx: () => 0,
      filteredAgents: () => [],
      slashOpen: () => false,
      filteredCmds: () => [],
      slashActiveIdx: () => 0,
      skillOpen: () => false,
      filteredSkills: () => [],
      skillActiveIdx: () => 0,
      historyIndex: () => -1,
      applyFileMention,
      applyAgentMention: vi.fn(),
      applySlashCommand,
      applySkill,
      closeFileMentionPicker: vi.fn(),
      setFileMentionActiveIdx: vi.fn(),
      setSlashActiveIdx: vi.fn(),
      setSlashOpen: vi.fn(),
      setSkillActiveIdx: vi.fn(),
      setSkillOpen: vi.fn(),
      setHistoryIndex: vi.fn(),
      setSavedDraft: vi.fn(),
      historyBack: vi.fn(),
      historyForward: vi.fn(),
      handleSend,
      onQueueMode: vi.fn(),
    }

    const cases = [
      base,
      { ...base, shellMode: () => true },
      { ...base, slashOpen: () => true, filteredCmds: () => [{ name: 'clear', description: '' }] },
      {
        ...base,
        skillOpen: () => true,
        filteredSkills: () => [
          { path: '/s', name: 's', description: '', scope: 'user' as const, tags: [] },
        ],
      },
      {
        ...base,
        fileMentionOpen: () => true,
        fileMentionResults: () => [{ fileName: 'a.ts', relativePath: 'a.ts', dir: '' }],
      },
    ]

    for (const cfg of cases) {
      const handler = useComposerTextareaKeyboard(cfg)
      // SAFETY: synthetic KeyboardEvent objects supply only the properties read by the handler.
      handler({
        key: 'Enter',
        isComposing: true,
        keyCode: 13,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)
      handler({
        key: 'Enter',
        isComposing: false,
        keyCode: 229,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)
    }
    expect([
      handleSend.mock.calls.length,
      onShellSend.mock.calls.length,
      applySlashCommand.mock.calls.length,
      applySkill.mock.calls.length,
      applyFileMention.mock.calls.length,
    ]).toEqual([0, 0, 0, 0, 0])
  })
})
