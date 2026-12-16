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
  return {
    id,
    role: 'assistant',
    text: '',
    toolCards: [],
    timestamp: 1000,
    ...overrides,
  }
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

describe('PR B: Pure-renderer StepsCard & checklistSteps parser', () => {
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

  it('coalesces updates without flicker when a newer checklist call is streaming with partial args', () => {
    const first = makeCard({
      toolCallId: 's1',
      toolName: 'update_steps',
      args: {
        steps: [
          { title: 'Step one', status: 'done' },
          { title: 'Step two', status: 'in_progress' },
        ],
      },
    })
    const streamingSecond = makeCard({
      toolCallId: 's2',
      toolName: 'update_steps',
      args: {},
      streaming: true,
    })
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

    expect(container.querySelectorAll('.steps-card').length).toBe(1)
    expect(container.querySelector('.steps-card-count')?.textContent).toBe('1/2 steps')
    expect(container.querySelector('.steps-card-icon.spin')).toBeTruthy()
    expect(container.querySelector('.tool-row')).toBeNull()

    setMessages([
      makeMsg('m1', { toolCards: [first] }),
      makeMsg('m2', {
        toolCards: [
          makeCard({
            toolCallId: 's2',
            toolName: 'update_steps',
            args: {
              steps: [
                { title: 'Step one', status: 'done' },
                { title: 'Step two', status: 'done' },
              ],
            },
          }),
        ],
      }),
    ])
    flush()
    expect(container.querySelector('.steps-card-count')?.textContent).toBe('2/2 steps')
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

    expect(container.querySelector('.steps-card-title')?.textContent).toBe('Valid step')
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
    expect(container.querySelector('.steps-card')).toBeNull()
    expect(container.querySelector('.tool-row')).toBeTruthy()
  })

  it('preserves user collapse across subsequent step updates and renders static icon when stopped', () => {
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

    // Stop streaming -> in_progress icon must NOT spin, incomplete card stays expanded.
    setStreaming(false)
    flush()
    expect(container.querySelector('.steps-card-list')).toBeTruthy()
    expect(container.querySelector('.steps-card-icon.spin')).toBeNull()

    // User collapses manually -> stays collapsed even when a new update_steps arrives.
    const header = container.querySelector<HTMLButtonElement>('.steps-card-header')
    if (!header) throw new Error('expected .steps-card-header')
    fireEvent.click(header)
    flush()
    expect(container.querySelector('.steps-card-list')).toBeNull()

    setStreaming(true)
    setMessages([
      makeMsg('m1', {
        toolCards: [
          makeCard({
            toolCallId: 't2',
            args: {
              steps: [
                { title: 'Working step', status: 'done' },
                { title: 'Next step', status: 'in_progress' },
              ],
            },
          }),
        ],
      }),
    ])
    flush()
    expect(container.querySelector('.steps-card-list')).toBeNull()
    expect(container.querySelector('.steps-card-count')?.textContent).toBe('1/2 steps')
  })

  it('renders exactly one StepsCard above multi-chunk interleaved turns without leaking plan calls into worklog', () => {
    const messages: SessionHistoryMessage[] = [
      makeMsg('m1', {
        toolCards: [
          makeCard({
            toolCallId: 'p1',
            toolName: 'update_plan',
            args: { plan: [{ step: 'Inspect', status: 'in_progress' }] },
          }),
          makeCard({ toolCallId: 'r1', toolName: 'read', args: { path: 'src/a.ts' } }),
        ],
      }),
      makeMsg('m2', { text: 'First explanation' }),
      makeMsg('m3', {
        toolCards: [
          makeCard({ toolCallId: 'e1', toolName: 'edit', args: { path: 'src/a.ts' } }),
          makeCard({
            toolCallId: 'p2',
            toolName: 'update_plan',
            args: {
              plan: [
                { step: 'Inspect', status: 'completed' },
                { step: 'Verify', status: 'completed' },
              ],
            },
          }),
        ],
      }),
      makeMsg('m4', { text: 'Final summary' }),
    ]

    const { container } = render(() => (
      <AssistantMessageGroup
        messages={messages}
        agentStreaming={false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    flush()

    expect(container.querySelectorAll('.steps-card').length).toBe(1)
    expect(container.querySelector('.steps-card-count')?.textContent).toBe('2/2 steps')
    // Completed turn auto-collapses when allDone && !agentStreaming.
    expect(container.querySelector('.steps-card-list')).toBeNull()
    // Neither worklog chunk renders update_plan as a GenericToolRow.
    expect(container.textContent).not.toContain('update_plan')
  })
})
