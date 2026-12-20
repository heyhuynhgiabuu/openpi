// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditToolRow } from '../src/components/conversation/EditToolRow'
import { FileToolRow } from '../src/components/conversation/FileToolRow'
import { extractDiffStats } from '../src/components/conversation/toolCardHelpers'
import { buildNarrativeChunks, TurnWorklog } from '../src/components/conversation/TurnWorklog'
import { ReviewPane } from '../src/components/review/ReviewPane'
import { normalizeReviewPath } from '../src/components/review/reviewCardHelpers'
import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { GitChangedFile, OpenPiConversationView } from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

afterEach(() => cleanup())

describe('PR A1: Antigravity worklog, diff stats/pills, and ReviewPane async focus', () => {
  it('extractDiffStats parses explicit details, unified patch, and legacy edit pairs', () => {
    const base: ToolCard = {
      toolCallId: 'c1',
      toolName: 'edit',
      args: { path: 'src/a.ts' },
      output: '',
      isError: false,
      streaming: false,
    }
    expect(
      extractDiffStats({
        ...base,
        toolName: 'write',
        details: { created: true, added: 5, removed: 0 },
      })
    ).toEqual({ created: true, added: 5, removed: 0 })
    expect(
      extractDiffStats({
        ...base,
        details: {
          patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n---flag\n+++count\n+new2\n keep',
        },
      })
    ).toEqual({ created: false, added: 2, removed: 1 })
  })

  it('projects unmatched streaming toolCalls into preparingToolCount and keeps work chunk IDs stable across commit', () => {
    const view: OpenPiConversationView = {
      conversationId: 7,
      sessionId: 's7',
      sessionName: null,
      cwd: '/tmp/repo',
      status: 'running',
      model: null,
      thinkingLevel: 'off',
      entries: [],
      hasMoreBefore: false,
      beforeEntryId: null,
      live: {
        streamingMessage: {
          content: [
            { type: 'toolCall', id: 'prep-1', name: 'read', arguments: {} },
            { type: 'toolCall', id: 'prep-2', name: 'edit', arguments: {} },
          ],
        },
        tools: [],
        nestedTools: [],
        compactions: [],
      },
      queue: { steering: [], followUp: [] },
      subagents: [],
    }
    const msgs = conversationViewToMessages(view)
    expect(msgs).toHaveLength(1)
    if (msgs[0]?.role === 'assistant') {
      expect(msgs[0].toolCards).toHaveLength(0)
      expect(msgs[0].preparingToolCount).toBe(2)
    }

    const liveChunks = buildNarrativeChunks([
      {
        id: 'live-7',
        role: 'assistant',
        text: '',
        toolCards: [],
        preparingToolCount: 2,
        streaming: true,
      },
    ])
    const committedChunks = buildNarrativeChunks([
      {
        id: 'entry-42',
        role: 'assistant',
        text: '',
        toolCards: [
          {
            toolCallId: 'prep-1',
            toolName: 'read',
            args: { path: 'a.ts' },
            output: 'ok',
            isError: false,
            streaming: false,
          },
        ],
      },
    ])
    expect(liveChunks[0]?.id).toBe('work-0')
    expect(committedChunks[0]?.id).toBe('work-0')
  })

  it('renders Preparing tool calls (N), dynamic live focus header, and streaming-only viewport class', () => {
    const prep = render(() => (
      <TurnWorklog
        segments={[]}
        preparingToolCount={2}
        hasFinalText={false}
        durationMs={0}
        agentStreaming={true}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    expect(screen.getByText('Preparing tool calls (2)')).toBeTruthy()
    expect(prep.container.querySelector('.turn-worklog-toggle')).toBeNull()
    prep.unmount()

    const readingCard: ToolCard = {
      toolCallId: 'r1',
      toolName: 'read',
      args: { path: 'src/subagents.ts' },
      output: '',
      isError: false,
      streaming: true,
    }
    const live = render(() => (
      <TurnWorklog
        segments={[
          {
            id: 'rail-1',
            kind: 'rail',
            cards: [readingCard, { ...readingCard, toolCallId: 'r2', streaming: false }],
          },
        ]}
        hasFinalText={false}
        durationMs={0}
        agentStreaming={true}
        shouldShimmerTool={() => true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    expect(live.container.querySelector('.turn-worklog-label')?.textContent).toBe(
      'Reading subagents.ts'
    )
    expect(live.container.querySelector('.turn-worklog-body.is-streaming-viewport')).toBeTruthy()
    live.unmount()

    const historical = render(() => (
      <TurnWorklog
        segments={[{ id: 'rail-1', kind: 'rail', cards: [{ ...readingCard, streaming: false }] }]}
        hasFinalText={false}
        durationMs={3000}
        agentStreaming={false}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    expect(
      historical.container.querySelector('.turn-worklog-body.is-streaming-viewport')
    ).toBeNull()
  })

  it('renders non-nested interactive pills in EditToolRow and FileToolRow and fires onFileClick / onOpenDiff', () => {
    const onFileClick = vi.fn()
    const onOpenDiff = vi.fn()
    const editCard: ToolCard = {
      toolCallId: 'e1',
      toolName: 'write',
      args: { path: 'src/newFile.ts', content: 'line1\nline2' },
      details: { created: true, added: 2, removed: 0 },
      output: 'Successfully wrote',
      isError: false,
      streaming: false,
    }
    const readCard: ToolCard = {
      toolCallId: 'r1',
      toolName: 'read',
      args: { path: 'src/newFile.ts', offset: 1, limit: 2 },
      output: 'line1\nline2',
      isError: false,
      streaming: false,
    }
    const { container } = render(() => (
      <>
        <EditToolRow
          card={editCard}
          onFileClick={onFileClick}
          onOpenDiff={onOpenDiff}
          displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        />
        <FileToolRow card={readCard} onFileClick={onFileClick} />
      </>
    ))
    expect(container.querySelector('button button')).toBeNull()
    expect(screen.getByText('Created')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: /newFile\.ts/i })[0])
    expect(onFileClick).toHaveBeenCalledWith('src/newFile.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Open Diff' }))
    expect(onOpenDiff).toHaveBeenCalledWith('src/newFile.ts')
  })

  it('ReviewPane preserves requested absolute path focus across async git.getStatus resolution and consumes selection', async () => {
    expect(normalizeReviewPath('/tmp/repo/src/target.ts', '/tmp/repo')).toBe('src/target.ts')
    expect(normalizeReviewPath('/srv/app/src/a.ts', 'ssh://devbox/%2Fsrv%2Fapp')).toBe('src/a.ts')
    const onConsume = vi.fn()
    let resolveStatus: ((val: { files: GitChangedFile[] }) => void) | undefined
    const statusPromise = new Promise<{ files: GitChangedFile[] }>((res) => {
      resolveStatus = res
    })
    const getDiff = vi.fn(async () => ({
      path: 'src/target.ts',
      patch: '',
      additions: 1,
      deletions: 0,
      binary: false,
    }))
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        git: {
          getStatus: vi.fn(() => statusPromise),
          getDiff,
          onStatusChanged: () => () => undefined,
        },
      },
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
        requestedGitSelection={{ path: '/tmp/repo/src/target.ts', nonce: 123 }}
        onConsumeRequestedGitSelection={onConsume}
        comments={[]}
        onAddComment={vi.fn()}
        onRemoveComment={vi.fn()}
        fileContentFor={() => null}
        ensureFileContent={async () => null}
      />
    ))
    resolveStatus?.({
      files: [
        { path: 'src/alpha.ts', status: 'M', staged: false, added: 1, removed: 0 },
        { path: 'src/target.ts', status: 'M', staged: false, added: 3, removed: 1 },
      ],
    })
    await vi.waitFor(() => {
      expect(onConsume).toHaveBeenCalledTimes(1)
      expect(getDiff).toHaveBeenCalledWith('src/target.ts', '/tmp/repo')
    })
  })
})
