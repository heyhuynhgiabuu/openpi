// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractLatestChecklist,
  isChecklistToolCard,
  parseChecklistArgs,
} from '../src/components/conversation/checklistSteps'
import { AssistantMessageGroup } from '../src/components/conversation/Messages'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { SessionHistoryMessage } from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

function makeMsg(
  id: string,
  overrides: Partial<SessionHistoryMessage> = {}
): SessionHistoryMessage {
  return { id, role: 'assistant', text: '', toolCards: [], timestamp: 1000, ...overrides }
}

function makeCard(overrides: Partial<ToolCard> = {}): ToolCard {
  return {
    toolCallId: 'c1',
    toolName: 'update_steps',
    args: {},
    output: '',
    isError: false,
    streaming: false,
    ...overrides,
  }
}

afterEach(() => cleanup())

describe('PR B: Antigravity-style inline StepsProgressTrigger & StepsListCard', () => {
  it('parses update_steps, update_plan, todowrite, todo_write, array-key fallback, and status normalization', () => {
    const plan = parseChecklistArgs({
      steps: 'not-an-array',
      explanation: 'Executing slice 1',
      plan: [
        { step: 'Read files', status: 'COMPLETED' },
        { step: 'Edit code', status: 'in-progress' },
        { step: 'Skip legacy', status: 'cancelled' },
        { step: 'Bool done', completed: true },
        { label: 'Failed check', status: 'error' },
      ],
    })
    expect(plan).toEqual({
      explanation: 'Executing slice 1',
      items: [
        { title: 'Read files', status: 'done' },
        { title: 'Edit code', status: 'in_progress' },
        { title: 'Skip legacy', status: 'skipped' },
        { title: 'Bool done', status: 'done' },
        { title: 'Failed check', status: 'failed' },
      ],
    })

    const todos = parseChecklistArgs({
      todos: [
        { id: '1', content: 'Add parser', status: 'done' },
        { id: '2', content: 'Add tests', status: 'pending' },
      ],
    })
    expect(todos?.items).toEqual([
      { title: 'Add parser', status: 'done' },
      { title: 'Add tests', status: 'pending' },
    ])

    expect(parseChecklistArgs({ plan: [{ foo: 1 }] })).toBeNull()
    expect(isChecklistToolCard(makeCard({ toolName: 'todowrite', args: { todos: [] } }))).toBe(
      false
    )
    expect(
      isChecklistToolCard(
        makeCard({ toolName: 'todo_write', args: { todos: [{ content: 'A', status: 'pending' }] } })
      )
    ).toBe(true)
  })

  it('coalesces without flicker while streaming and disappears completely once all steps are done (2/2)', () => {
    const first = makeCard({
      toolCallId: 's1',
      args: {
        steps: [
          { title: 'Step one', status: 'done' },
          { title: 'Step two', status: 'in_progress' },
        ],
      },
    })
    const streamingSecond = makeCard({ toolCallId: 's2', args: {}, streaming: true })
    const [messages, setMessages] = createSignal<SessionHistoryMessage[]>([
      makeMsg('m1', { toolCards: [first] }),
      makeMsg('m2', { toolCards: [streamingSecond], streaming: true }),
    ])
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={messages()}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    flush()
    expect(container.querySelectorAll('.steps-trigger').length).toBe(1)
    expect(container.querySelector('.steps-trigger-count')?.textContent).toBe('1/2 steps')
    expect(container.querySelector('.steps-progress-ring')).toBeTruthy()
    expect(container.querySelector('.steps-card')).toBeTruthy()
    expect(container.querySelector('.steps-card-icon.spin')).toBeTruthy()
    expect(container.querySelector('.tool-row')).toBeNull()

    // Reach 2/2 done -> both inline trigger and box disappear completely.
    const doneSecond = makeCard({
      toolCallId: 's2',
      args: {
        steps: [
          { title: 'Step one', status: 'done' },
          { title: 'Step two', status: 'done' },
        ],
      },
    })
    setMessages([makeMsg('m1', { toolCards: [first] }), makeMsg('m2', { toolCards: [doneSecond] })])
    flush()
    expect(container.querySelector('.steps-trigger')).toBeNull()
    expect(container.querySelector('.steps-card')).toBeNull()
  })

  it('keeps errored checklist calls visible in TurnWorklog without overwriting an earlier valid snapshot', () => {
    const valid = makeCard({
      toolCallId: 'u1',
      toolName: 'todowrite',
      args: { todos: [{ content: 'Valid step', status: 'in_progress' }] },
    })
    const errored = makeCard({
      toolCallId: 'u2',
      toolName: 'todowrite',
      args: { todos: [{ content: 'Blocked step', status: 'done' }] },
      output: 'Blocked by policy',
      isError: true,
    })

    const snapshot = extractLatestChecklist([makeMsg('m1', { toolCards: [valid, errored] })])
    expect(snapshot?.items).toEqual([{ title: 'Valid step', status: 'in_progress' }])
    expect(isChecklistToolCard(errored)).toBe(false)

    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[makeMsg('m1', { toolCards: [valid, errored] })]}
        agentStreaming={false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    flush()

    expect(container.querySelector('.steps-trigger-count')?.textContent).toBe('0/1 steps')
    expect(container.querySelector('.tool-row.is-error')).toBeTruthy()
  })

  it('falls back to GenericToolRow for completed malformed checklist calls instead of hiding them', () => {
    const malformed = makeCard({
      toolCallId: 'bad1',
      toolName: 'update_plan',
      args: { plan: [{ unrelated: 123 }] },
      output: 'ok',
    })
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[makeMsg('m1', { toolCards: [malformed] })]}
        agentStreaming={false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    flush()
    expect(container.querySelector('.steps-trigger')).toBeNull()
    expect(container.querySelector('.steps-card')).toBeNull()
    expect(container.querySelector('.turn-worklog-header-row')).toBeNull()
    expect(container.querySelector('.tool-row')).toBeTruthy()
  })

  it('preserves user collapse across updates, renders static icon when stopped, and exposes sr-only status', () => {
    const [streaming, setStreaming] = createSignal(true)
    const [messages, setMessages] = createSignal<SessionHistoryMessage[]>([
      makeMsg('m1', {
        toolCards: [
          makeCard({
            toolCallId: 't1',
            args: { steps: [{ title: 'Working step', status: 'in_progress' }] },
          }),
        ],
      }),
    ])
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={messages()}
        agentStreaming={streaming()}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    flush()

    // While streaming, card is expanded and exposes .sr-only status.
    expect(container.querySelector('.steps-card')).toBeTruthy()
    expect(container.querySelector('.steps-card-item .sr-only')?.textContent).toBe('In progress: ')

    // User clicks inline trigger to collapse -> box disappears, only inline trigger remains.
    const trigger = container.querySelector<HTMLButtonElement>('.steps-trigger')
    if (!trigger) throw new Error('expected .steps-trigger')
    fireEvent.click(trigger)
    flush()
    expect(container.querySelector('.steps-card')).toBeNull()

    // Subsequent step update preserves user's collapsed choice.
    const updatedCard = makeCard({
      toolCallId: 't2',
      args: {
        steps: [
          { title: 'Working step', status: 'done' },
          { title: 'Next step', status: 'in_progress' },
        ],
      },
    })
    setMessages([makeMsg('m1', { toolCards: [updatedCard] })])
    flush()
    expect(container.querySelector('.steps-card')).toBeNull()
    expect(container.querySelector('.steps-trigger-count')?.textContent).toBe('1/2 steps')

    // Re-expand after streaming stops -> static icon (no .spin).
    setStreaming(false)
    fireEvent.click(trigger)
    flush()
    expect(container.querySelector('.steps-card')).toBeTruthy()
    expect(container.querySelector('.steps-card-icon.spin')).toBeNull()
  })

  it('places inline trigger beside Worked for Xs on multi-chunk turns and hides box until clicked when stopped', () => {
    const messages: SessionHistoryMessage[] = [
      makeMsg('m1', {
        durationMs: 60_000,
        toolCards: [
          makeCard({
            toolCallId: 'p1',
            toolName: 'update_plan',
            args: {
              plan: [
                { step: 'Inspect', status: 'completed' },
                { step: 'Verify', status: 'in_progress' },
              ],
            },
          }),
          makeCard({ toolCallId: 'r1', toolName: 'read', args: { path: 'src/a.ts' } }),
          makeCard({ toolCallId: 'e1', toolName: 'edit', args: { path: 'src/a.ts' } }),
        ],
      }),
      makeMsg('m2', { text: 'Summary so far' }),
    ]

    const { container } = render(() => (
      <AssistantMessageGroup
        messages={messages}
        agentStreaming={false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    flush()

    const headerRow = container.querySelector('.turn-worklog-header-row')
    expect(headerRow?.querySelector('.turn-worklog-toggle')).toBeTruthy()
    expect(headerRow?.querySelector('.steps-trigger-count')?.textContent).toBe('1/2 steps')
    // Collapsed when not streaming -> zero bordered box!
    expect(container.querySelector('.steps-card')).toBeNull()
    expect(container.textContent).not.toContain('update_plan')

    const trigger = headerRow?.querySelector<HTMLButtonElement>('.steps-trigger')
    if (!trigger) throw new Error('expected inline .steps-trigger')
    fireEvent.click(trigger)
    flush()
    expect(container.querySelector('.steps-card')).toBeTruthy()
    expect(container.querySelectorAll('.steps-card-item').length).toBe(2)

    // Hidden thinking-only chunk must fall back to standalone trigger, not drop it.
    cleanup()
    const hiddenCard = makeCard({
      toolCallId: 'p9',
      args: { steps: [{ title: 'Keep', status: 'in_progress' }] },
    })
    const { container: hiddenChunkContainer } = render(() => (
      <AssistantMessageGroup
        messages={[makeMsg('m1', { thinking: 'hidden reasoning', toolCards: [hiddenCard] })]}
        agentStreaming={true}
        displayPreferences={{ ...DEFAULT_DISPLAY_PREFERENCES, showReasoningSummaries: false }}
      />
    ))
    flush()
    expect(hiddenChunkContainer.querySelector('.steps-trigger-count')?.textContent).toBe(
      '0/1 steps'
    )
    expect(hiddenChunkContainer.querySelector('.steps-card')).toBeTruthy()
  })
})
