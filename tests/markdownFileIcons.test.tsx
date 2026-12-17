/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GenericToolRow } from '../src/components/conversation/GenericToolRow'
import { MarkdownContent } from '../src/components/conversation/MarkdownContent'
import { ReviewPane } from '../src/components/review/ReviewPane'

describe('markdown inline file icons & unified tool chevrons', () => {
  afterEach(() => {
    cleanup()
  })

  it('hydrates Material file icons onto .md-pill--file buttons and links without duplicates', async () => {
    const { container } = render(() => (
      <MarkdownContent
        text="See `electron/session/lifecycleIpc.ts` and [TerminalPanel.tsx](src/TerminalPanel.tsx)."
        onFileClick={vi.fn()}
      />
    ))

    await vi.waitFor(
      () => {
        const pills = container.querySelectorAll<HTMLElement>('.md-pill--file[data-file-path]')
        expect(pills.length).toBe(2)
        for (const pill of pills) {
          expect(pill.classList.contains('has-file-icon')).toBe(true)
          const imgs = pill.querySelectorAll<HTMLImageElement>(':scope > img.md-pill-icon')
          expect(imgs.length).toBe(1)
          expect(imgs[0].getAttribute('src')).toBeTruthy()
        }
      },
      { timeout: 10_000 }
    )
  })

  it('renders SVG chevrons (not Unicode text) in GenericToolRow when collapsed and expanded', async () => {
    const { container } = render(() => (
      <GenericToolRow
        card={{
          toolCallId: 't1',
          toolName: 'tool_search',
          args: { query: 'fork' },
          output: 'matched 2 tools',
          streaming: false,
          isError: false,
        }}
      />
    ))

    const chevron = container.querySelector('.tool-chevron')
    expect(chevron).toBeTruthy()
    expect(chevron?.querySelector('svg')).toBeTruthy()
    expect(chevron?.textContent?.trim()).toBe('')

    const header = container.querySelector<HTMLButtonElement>('.tool-ran-header')
    if (!header) throw new Error('expected .tool-ran-header')
    fireEvent.click(header)

    await vi.waitFor(() => {
      const expandedChevron = container.querySelector('.tool-chevron[data-open="true"]')
      expect(expandedChevron?.querySelector('svg')).toBeTruthy()
      expect(expandedChevron?.textContent?.trim()).toBe('')
    })
  })

  it('ReviewPane does not snap source back to git when switching to last-turn with requestedGitPath set', async () => {
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () => ({ files: [] })),
          getDiff: vi.fn(async () => null),
          onStatusChanged: () => () => undefined,
        },
      },
    })
    const [source, setSource] = createSignal<'git' | 'last-turn'>('git')
    const onSourceChange = vi.fn((next: 'git' | 'last-turn') => setSource(next))
    render(() => (
      <ReviewPane
        cwd="/tmp/repo"
        source={source()}
        onSourceChange={onSourceChange}
        agentReview={{
          changes: [],
          error: null,
          keep: vi.fn(),
          revert: vi.fn(),
          keepHunk: vi.fn(),
          revertHunk: vi.fn(),
          revertAll: vi.fn(),
          clear: vi.fn(),
        }}
        requestedGitPath="src/target.ts"
        comments={[]}
        onAddComment={vi.fn()}
        onRemoveComment={vi.fn()}
        fileContentFor={() => null}
        ensureFileContent={async () => null}
      />
    ))
    await vi.waitFor(() => expect(onSourceChange).toHaveBeenCalledTimes(1))
    setSource('last-turn')
    await Promise.resolve()
    await Promise.resolve()
    expect(source()).toBe('last-turn')
    expect(onSourceChange).toHaveBeenCalledTimes(1)
  })

  it('ReviewPane does not fall back to stale requestedGitPath after consuming requestedGitSelection', async () => {
    const getDiff = vi.fn(async (path: string) => ({
      path,
      patch: '',
      additions: 1,
      deletions: 0,
      binary: false,
    }))
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(async () => ({
            files: [
              { path: 'src/old.ts', status: 'M', staged: false, added: 1, removed: 0 },
              { path: 'src/new.ts', status: 'M', staged: false, added: 2, removed: 0 },
            ],
          })),
          getDiff,
          onStatusChanged: () => () => undefined,
        },
      },
    })
    const [selection, setSelection] = createSignal<{ path: string; nonce: number } | null>({
      path: 'src/new.ts',
      nonce: 1,
    })
    render(() => (
      <ReviewPane
        cwd="/tmp/repo"
        source="git"
        onSourceChange={vi.fn()}
        agentReview={{
          changes: [],
          error: null,
          keep: vi.fn(),
          revert: vi.fn(),
          keepHunk: vi.fn(),
          revertHunk: vi.fn(),
          revertAll: vi.fn(),
          clear: vi.fn(),
        }}
        requestedGitPath="src/old.ts"
        requestedGitSelection={selection()}
        onConsumeRequestedGitSelection={() => setSelection(null)}
        comments={[]}
        onAddComment={vi.fn()}
        onRemoveComment={vi.fn()}
        fileContentFor={() => null}
        ensureFileContent={async () => null}
      />
    ))
    await vi.waitFor(() => {
      expect(selection()).toBeNull()
      expect(getDiff).toHaveBeenCalledWith('src/new.ts', '/tmp/repo')
    })
    expect(getDiff).not.toHaveBeenCalledWith('src/old.ts', '/tmp/repo')
  })
})
