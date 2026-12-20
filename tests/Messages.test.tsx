import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { clearLiveActivityTimestampsForTest } from '../src/components/conversation/LiveActivityRow'
import { AssistantMessageGroup } from '../src/components/conversation/Messages'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { SessionHistoryMessage } from '../src/lib/ipc'
import { applySessionEvent } from '../src/lib/sessionEvents'
import type { Message } from '../src/types/session'
import { appendHistoryEntry, type HistoryReadState } from '../electron/session/sessionHistory'
import {
  codemodeToolEvents,
  codemodeTurnEvents,
  parseEvents,
  persistedCodemodeEntries,
} from './helpers/nestedToolEvents'

const baseMessage: SessionHistoryMessage = {
  id: 'msg-1',
  role: 'assistant',
  text: '',
  streaming: false,
  toolCards: [
    {
      toolCallId: 'tool-1',
      toolName: 'read',
      args: { path: 'src/index.ts' },
      output: 'ok',
      isError: false,
      streaming: false,
    },
    {
      toolCallId: 'tool-2',
      toolName: 'bash',
      args: { command: 'npm test' },
      output: 'running',
      isError: false,
      streaming: true,
    },
  ],
}

afterEach(() => cleanup())

describe('AssistantMessageGroup', () => {
  it('shimmers the running tool card while agent streaming is active', () => {
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[baseMessage]}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelectorAll('.tool-shimmer-scope')).toHaveLength(2)
    expect(container.querySelectorAll('.tool-shimmer-scope.is-tool-shimmering')).toHaveLength(1)
  })

  it('shimmers the latest visible tool while tool streaming state is between events', () => {
    const betweenEvents: SessionHistoryMessage = {
      ...baseMessage,
      toolCards: baseMessage.toolCards.map((c) => ({ ...c, streaming: false })),
    }
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[betweenEvents]}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelectorAll('.tool-shimmer-scope')).toHaveLength(2)
    expect(container.querySelectorAll('.tool-shimmer-scope.is-tool-shimmering')).toHaveLength(1)
  })

  it('does not shimmer any tool card when none are running', () => {
    const stopped: SessionHistoryMessage = {
      ...baseMessage,
      toolCards: baseMessage.toolCards.map((c) => ({ ...c, streaming: false })),
    }
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[stopped]}
        agentStreaming={false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelectorAll('.tool-shimmer-scope')).toHaveLength(2)
    expect(container.querySelectorAll('.tool-shimmer-scope.is-tool-shimmering')).toHaveLength(0)
  })

  it('keeps mid-turn narrative text visible outside collapsed worklogs', () => {
    const interleaved: SessionHistoryMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: 'Inspecting the failing test next.',
        durationMs: 2_000,
        toolCards: [
          {
            toolCallId: 't1',
            toolName: 'read',
            args: { path: 'src/a.ts' },
            output: 'ok',
            isError: false,
            streaming: false,
          },
        ],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'All tests pass now.',
        durationMs: 5_000,
        toolCards: [
          {
            toolCallId: 't2',
            toolName: 'bash',
            args: { command: 'vitest' },
            output: 'ok',
            isError: false,
            streaming: false,
          },
        ],
      },
    ]

    const { container } = render(() => (
      <AssistantMessageGroup
        messages={interleaved}
        agentStreaming={false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(screen.getByText('Inspecting the failing test next.')).toBeTruthy()
    expect(screen.getByText('All tests pass now.')).toBeTruthy()
    const toggles = container.querySelectorAll('.turn-worklog-toggle')
    expect(toggles).toHaveLength(2)
    expect(toggles[0]?.getAttribute('aria-expanded')).toBe('false')
    expect(toggles[1]?.getAttribute('aria-expanded')).toBe('false')
  })

  it('mounts LiveActivityRow while streaming and unmounts cleanly when streaming stops', async () => {
    vi.useFakeTimers()
    clearLiveActivityTimestampsForTest()
    try {
      const [streaming, setStreaming] = createSignal(true)
      const singleToolMsg: SessionHistoryMessage = {
        ...baseMessage,
        toolCards: [baseMessage.toolCards[1]],
      }
      const { container } = render(() => (
        <AssistantMessageGroup
          messages={[singleToolMsg]}
          agentStreaming={streaming()}
          displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        />
      ))

      expect(container.querySelector('.live-activity-row')?.textContent).toContain('Running bash')
      vi.advanceTimersByTime(3_000)
      await Promise.resolve()
      expect(container.querySelector('.live-activity-row')?.textContent).toContain('3s')

      setStreaming(false)
      await Promise.resolve()
      expect(container.querySelector('.live-activity-row')).toBeNull()

      // Subsequent thinking phase with the same live message id starts fresh at 0s
      vi.advanceTimersByTime(10_000)
      const [phase2, setPhase2] = createSignal(true)
      const thinkingMsg: SessionHistoryMessage = {
        id: 'live-1',
        role: 'assistant',
        text: '',
        thinking: 'Second phase',
        streaming: true,
        toolCards: [],
      }
      const second = render(() => (
        <AssistantMessageGroup
          messages={[thinkingMsg]}
          agentStreaming={phase2()}
          displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        />
      ))
      expect(second.container.querySelector('.live-activity-row')?.textContent).toBe('Thinking…')
      vi.advanceTimersByTime(4_000)
      await Promise.resolve()
      expect(second.container.querySelector('.live-activity-row')?.textContent).toContain('4s')
      setPhase2(false)
      await Promise.resolve()
      vi.advanceTimersByTime(10_000)
      setPhase2(true)
      await Promise.resolve()
      expect(second.container.querySelector('.live-activity-row')?.textContent).toBe('Thinking…')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps finished earlier work chunks collapsed while a later chunk is still streaming', () => {
    const tool = (toolCallId: string, toolName: string, streaming: boolean) => ({
      toolCallId,
      toolName,
      args: {},
      output: streaming ? '' : 'ok',
      isError: false,
      streaming,
    })
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            text: 'Step one done.',
            durationMs: 2_000,
            toolCards: [tool('t1', 'read', false)],
          },
          {
            id: 'm2',
            role: 'assistant',
            text: '',
            streaming: true,
            toolCards: [tool('t2', 'bash', true)],
          },
        ]}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    const firstToggle = container.querySelector('.turn-worklog-toggle')
    expect(firstToggle?.getAttribute('aria-expanded')).toBe('false')
    expect(firstToggle?.textContent).toContain('Explored 1 file · 2s')
  })
})

describe('AssistantMessageGroup with a codemode run and its nested write', () => {
  const assistantRows = (messages: Message[]) =>
    messages.filter((m): m is SessionHistoryMessage => m.role === 'assistant')
  const fold = (events: ReturnType<typeof parseEvents>) =>
    events.reduce<Message[]>((messages, event) => applySessionEvent(messages, event), [])

  function renderRail(messages: SessionHistoryMessage[], agentStreaming: boolean) {
    return render(() => (
      <AssistantMessageGroup
        messages={messages}
        agentStreaming={agentStreaming}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    )).container
  }

  it('draws one running card while the nested call runs, not one per call', () => {
    const tool = codemodeToolEvents()
    const live = fold(
      parseEvents([
        { type: 'message_start', message: { role: 'assistant', timestamp: 1 } },
        tool.start,
        tool.nestedStart,
        tool.nestedEnd,
      ])
    )
    const container = renderRail(assistantRows(live), true)

    expect(container.querySelectorAll('.tool-shimmer-scope')).toHaveLength(1)
    expect(container.querySelectorAll('.tool-shimmer-scope.is-tool-shimmering')).toHaveLength(1)
  })

  it('draws the same single settled card live and after the history reloads', async () => {
    const live = renderRail(assistantRows(fold(codemodeTurnEvents())), false)
    const resumed: SessionHistoryMessage[] = []
    const state: HistoryReadState = { lastUserTimestampMs: null }
    for (const entry of persistedCodemodeEntries()) appendHistoryEntry(resumed, entry, state)
    const reloaded = renderRail(
      resumed.filter((m) => m.role === 'assistant'),
      false
    )

    for (const container of [live, reloaded]) {
      const toggle = container.querySelector('.turn-worklog-toggle')
      expect(toggle).not.toBeNull()
      expect(toggle?.getAttribute('aria-expanded')).toBe('false')
      if (toggle) fireEvent.click(toggle)
      await Promise.resolve()
      expect(container.querySelectorAll('.tool-shimmer-scope')).toHaveLength(1)
      expect(container.querySelectorAll('.is-tool-shimmering')).toHaveLength(0)
    }
    expect(live.querySelector('.tool-row')?.outerHTML).toBe(
      reloaded.querySelector('.tool-row')?.outerHTML
    )
  })
})
