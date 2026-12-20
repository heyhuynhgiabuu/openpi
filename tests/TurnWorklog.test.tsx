import { fireEvent, render, screen } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { TurnDiffPill } from '../src/components/conversation/TurnDiffPill'
import {
  buildSegments,
  formatWorkDuration,
  splitTurnSegments,
  TurnWorklog,
} from '../src/components/conversation/TurnWorklog'
import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type {
  AgentReviewChange,
  OpenPiConversationView,
  SessionHistoryMessage,
} from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

function makeToolCard(overrides: Partial<ToolCard> = {}): ToolCard {
  return {
    toolCallId: 'call-1',
    toolName: 'read',
    output: 'ok',
    isError: false,
    streaming: false,
    args: { path: 'src/app.ts' },
    ...overrides,
  }
}

describe('TurnWorklog & TurnDiffPill', () => {
  it('splits intermediate work segments from the final answer text', () => {
    const messages: SessionHistoryMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: 'Checking files...',
        thinking: 'Need to inspect ipc.ts',
        toolCards: [makeToolCard({ toolCallId: 'c1' }), makeToolCard({ toolCallId: 'c2' })],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'All done!',
        toolCards: [],
      },
    ]

    const segments = buildSegments(messages)
    const { workSegments, finalText } = splitTurnSegments(segments)

    expect(finalText?.content).toBe('All done!')
    expect(workSegments.map((s) => s.kind)).toEqual(['thinking', 'rail', 'text'])
  })

  it('collapses completed worklog cleanly and expands on click, while auto-expanding on error', async () => {
    const messages: SessionHistoryMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: '',
        toolCards: [makeToolCard({ toolCallId: 'c1' }), makeToolCard({ toolCallId: 'c2' })],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Final summary',
        toolCards: [],
      },
    ]
    const { workSegments } = splitTurnSegments(buildSegments(messages))

    render(() => (
      <TurnWorklog
        segments={workSegments}
        durationMs={12_400}
        hasFinalText={true}
        agentStreaming={false}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    const toggle = screen.getByRole('button', { name: /Explored 2 files · 12s/i })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    await Promise.resolve()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('auto-expands worklog when a tool call failed', () => {
    const messages: SessionHistoryMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: '',
        toolCards: [makeToolCard({ toolCallId: 'c1', isError: true })],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Hit an error',
        toolCards: [],
      },
    ]
    const { workSegments } = splitTurnSegments(buildSegments(messages))

    render(() => (
      <TurnWorklog
        segments={workSegments}
        durationMs={65_000}
        hasFinalText={true}
        agentStreaming={false}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    const toggle = screen.getByRole('button', { name: /Explored 1 file · 1m 5s.*1 failed/i })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.className).toContain('has-error')
  })

  it('formats durations across sub-second, seconds, and minute rounding boundaries', () => {
    expect(formatWorkDuration(400)).toBe('400ms')
    expect(formatWorkDuration(8_200)).toBe('8s')
    expect(formatWorkDuration(59_600)).toBe('1m')
    expect(formatWorkDuration(119_600)).toBe('2m')
    expect(formatWorkDuration(120_000)).toBe('2m')
    expect(formatWorkDuration(125_000)).toBe('2m 5s')
  })

  it('renders nothing when only thinking exists and showReasoningSummaries is disabled', () => {
    const { container } = render(() => (
      <TurnWorklog
        segments={[{ kind: 'thinking', content: 'hidden thoughts', id: 'm1:thinking' }]}
        durationMs={2_000}
        hasFinalText={true}
        agentStreaming={false}
        shouldShimmerTool={() => false}
        displayPreferences={{ ...DEFAULT_DISPLAY_PREFERENCES, showReasoningSummaries: false }}
      />
    ))

    expect(container.querySelector('.turn-worklog')).toBeNull()
  })

  it('renders ThinkingBlock collapsed by default as Thought for Xs / Thinking…', () => {
    const { container, unmount } = render(() => (
      <TurnWorklog
        segments={[
          { kind: 'thinking', content: 'Detailed reasoning', durationMs: 5_000, id: 'm1:thinking' },
        ]}
        durationMs={5_000}
        hasFinalText={false}
        agentStreaming={false}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    const details = container.querySelector('details.thinking-block')
    expect(details).toBeTruthy()
    expect(details?.hasAttribute('open')).toBe(false)
    expect(screen.getByText('Thought for 5s')).toBeTruthy()
    unmount()

    const streaming = render(() => (
      <TurnWorklog
        segments={[{ kind: 'thinking', content: 'Working…', streaming: true, id: 'm2:thinking' }]}
        durationMs={0}
        hasFinalText={false}
        agentStreaming={true}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    expect(streaming.container.querySelector('details.thinking-block')?.hasAttribute('open')).toBe(
      false
    )
    expect(screen.getByText('Thinking…')).toBeTruthy()
  })

  it('renders TurnDiffPill totals and fires onOpenReview on click', () => {
    const onOpenReview = vi.fn()
    const changes: AgentReviewChange[] = [
      {
        id: '1',
        path: 'src/a.ts',
        toolCallId: 't1',
        toolName: 'edit',
        status: 'modified',
        createdAt: 1,
        diff: '',
        beforeContent: 'a',
        afterContent: 'b',
        totalAdded: 10,
        totalRemoved: 3,
        truncated: false,
        hunks: [],
      },
      {
        id: '2',
        path: 'src/b.ts',
        toolCallId: 't2',
        toolName: 'write',
        status: 'created',
        createdAt: 2,
        diff: '',
        beforeContent: null,
        afterContent: 'x',
        totalAdded: 4,
        totalRemoved: 0,
        truncated: false,
        hunks: [],
      },
    ]

    render(() => <TurnDiffPill changes={changes} onOpenReview={onOpenReview} />)

    expect(screen.getByText('2 files changed')).toBeTruthy()
    expect(screen.getByText('+14')).toBeTruthy()
    expect(screen.getByText('-3')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Review/i }))
    expect(onOpenReview).toHaveBeenCalledTimes(1)
  })

  it('derives durable step durationMs and clamps multi-hour gaps', () => {
    const base = 1_700_000_000_000
    const view: OpenPiConversationView = {
      conversationId: 1,
      sessionId: 'sess-1',
      sessionName: null,
      cwd: '/tmp/repo',
      status: 'idle',
      model: null,
      thinkingLevel: 'off',
      entries: [
        { id: 1, kind: 'message', role: 'user', content: 'hi', timestamp: base },
        {
          id: 2,
          kind: 'message',
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'a.ts' } }],
          timestamp: base + 2_000,
        },
        {
          id: 3,
          kind: 'message',
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'read',
          content: 'file contents',
          timestamp: base + 12_000,
        },
        { id: 4, kind: 'message', role: 'assistant', content: 'step 2', timestamp: base + 15_000 },
        { id: 5, kind: 'message', role: 'user', content: 'next day', timestamp: base + 20_000 },
        {
          id: 6,
          kind: 'message',
          role: 'assistant',
          content: 'after idle gap',
          timestamp: base + 20_000 + 3_600_000,
        },
      ],
      hasMoreBefore: false,
      beforeEntryId: null,
      live: {
        tools: [],
        nestedTools: [],
        compactions: [],
      },
      queue: {
        steering: [],
        followUp: [],
      },
      subagents: [],
    }

    const messages = conversationViewToMessages(view)
    const step1 = messages[1]
    const step2 = messages[2]
    const afterGap = messages[4]
    const firstTurnTotal =
      (step1?.role === 'assistant' ? (step1.durationMs ?? 0) : 0) +
      (step2?.role === 'assistant' ? (step2.durationMs ?? 0) : 0)
    expect(firstTurnTotal).toBe(15_000)
    expect(afterGap?.role === 'assistant' ? afterGap.durationMs : undefined).toBeUndefined()
  })
})
