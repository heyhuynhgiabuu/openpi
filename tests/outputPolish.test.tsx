// @vitest-environment jsdom
import { cleanup, render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ConfirmGateActions } from '../src/components/ConfirmGateActions'
import { AssistantMessageGroup } from '../src/components/conversation/Messages'
import { ThinkingBlock } from '../src/components/conversation/ThinkingBlock'
import { TurnWorklog } from '../src/components/conversation/TurnWorklog'
import { isWorkChunkFoldable, type Segment } from '../src/components/conversation/worklogChunks'
import { SubagentInlineGateCard } from '../src/components/workbench/SubagentInlineGateCard'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { SessionHistoryMessage } from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

afterEach(() => cleanup())

function makeTool(id: string, name: string, streaming: boolean): ToolCard {
  return {
    toolCallId: id,
    toolName: name,
    args: name === 'bash' ? { command: 'npm test' } : { path: 'src/a.ts' },
    output: streaming ? '' : 'ok',
    isError: false,
    streaming,
  }
}

describe('isWorkChunkFoldable', () => {
  it('matches visibility and threshold rules across segments and reasoning visibility', () => {
    const oneTool: Segment[] = [{ kind: 'rail', id: 'r1', cards: [makeTool('t1', 'read', false)] }]
    const twoTools: Segment[] = [
      {
        kind: 'rail',
        id: 'r1',
        cards: [makeTool('t1', 'read', false), makeTool('t2', 'bash', true)],
      },
    ]
    const thinkingOnly: Segment[] = [
      { kind: 'thinking', id: 'th1', content: 'plan', streaming: false },
    ]
    const thinkingAndTool: Segment[] = [...thinkingOnly, ...oneTool]

    expect(isWorkChunkFoldable([], false, true)).toBe(false)
    expect(isWorkChunkFoldable([], true, true)).toBe(false)
    expect(isWorkChunkFoldable(oneTool, false, true)).toBe(false)
    expect(isWorkChunkFoldable(oneTool, true, true)).toBe(true)
    expect(isWorkChunkFoldable(twoTools, false, true)).toBe(true)
    expect(isWorkChunkFoldable(thinkingOnly, true, false)).toBe(false)
    expect(isWorkChunkFoldable(thinkingOnly, true, true)).toBe(true)
    expect(isWorkChunkFoldable(thinkingAndTool, false, true)).toBe(false)
    expect(isWorkChunkFoldable(thinkingAndTool, false, false)).toBe(false)
  })
})

describe('LiveActivityRow deduplication', () => {
  it('hides LiveActivityRow when trailing streaming work chunk is foldable and shows shimmer on worklog', () => {
    const msg: SessionHistoryMessage = {
      id: 'm1',
      role: 'assistant',
      text: '',
      streaming: false,
      toolCards: [makeTool('t1', 'read', false), makeTool('t2', 'bash', true)],
    }
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[msg]}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelector('.live-activity-row')).toBeNull()
    expect(container.querySelector('.turn-worklog-label.shimmer-text')).not.toBeNull()
    expect(
      container.querySelector('.turn-worklog-header-row > output.sr-only[aria-live="polite"]')
        ?.textContent
    ).toContain('Running npm test')
  })

  it('shows LiveActivityRow when trailing streaming work chunk has a single tool card', () => {
    const msg: SessionHistoryMessage = {
      id: 'm1',
      role: 'assistant',
      text: '',
      streaming: false,
      toolCards: [makeTool('t1', 'bash', true)],
    }
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={[msg]}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelector('.live-activity-row')?.textContent).toContain('Running bash')
  })

  it('keeps LiveActivityRow visible for a single streaming tool after earlier settled text', () => {
    const messages: SessionHistoryMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: 'Step one done.',
        durationMs: 1_500,
        toolCards: [makeTool('t1', 'read', false)],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        streaming: true,
        toolCards: [makeTool('t2', 'bash', true)],
      },
    ]
    const { container } = render(() => (
      <AssistantMessageGroup
        messages={messages}
        agentStreaming={true}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelector('.live-activity-row')?.textContent).toContain('Running bash')
  })
})

describe('shimmer leaf class toggling', () => {
  it('toggles .shimmer-text on TurnWorklog summary label based on running state', async () => {
    const [streaming, setStreaming] = createSignal(true)
    const segments: Segment[] = [
      {
        kind: 'rail',
        id: 'r1',
        cards: [makeTool('t1', 'read', false), makeTool('t2', 'bash', false)],
      },
    ]
    const { container } = render(() => (
      <TurnWorklog
        segments={segments}
        hasFinalText={false}
        durationMs={2_000}
        agentStreaming={streaming()}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))

    expect(container.querySelector('.turn-worklog-label')?.classList.contains('shimmer-text')).toBe(
      true
    )
    setStreaming(false)
    await Promise.resolve()
    expect(container.querySelector('.turn-worklog-label')?.classList.contains('shimmer-text')).toBe(
      false
    )
  })

  it('toggles .shimmer-text on ThinkingBlock heading span based on streaming prop', async () => {
    const [streaming, setStreaming] = createSignal(true)
    const { container } = render(() => (
      <ThinkingBlock text="Checking diff" streaming={streaming()} durationMs={2_000} show={true} />
    ))

    expect(
      container.querySelector('.thinking-summary > span')?.classList.contains('shimmer-text')
    ).toBe(true)
    setStreaming(false)
    await Promise.resolve()
    expect(
      container.querySelector('.thinking-summary > span')?.classList.contains('shimmer-text')
    ).toBe(false)
  })
})

describe('permission gate button variants', () => {
  it('omits Cancel by default, supports opt-in showCancel, and styles No/Yes distinctly', () => {
    const { getByRole, queryByRole } = render(() => (
      <ConfirmGateActions onConfirm={vi.fn()} onCancel={vi.fn()} />
    ))

    expect(queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(getByRole('button', { name: 'No' }).className).toContain('ask-btn-secondary')
    expect(getByRole('button', { name: 'Yes' }).className).toContain('ask-btn-primary')

    cleanup()

    const withCancel = render(() => (
      <ConfirmGateActions showCancel={true} onConfirm={vi.fn()} onCancel={vi.fn()} />
    ))
    expect(withCancel.getByRole('button', { name: 'Cancel' }).className).toContain('ask-btn-ghost')
  })

  it('orders Allow once rightmost for rememberOptions and keeps variants inside SubagentInlineGateCard', () => {
    const rememberView = render(() => (
      <ConfirmGateActions
        rememberOptions={[{ scope: 'conversation', label: 'Allow for conversation' }]}
        onConfirm={vi.fn()}
      />
    ))
    const labels = Array.from(rememberView.container.querySelectorAll('button')).map((b) =>
      b.textContent?.trim()
    )
    expect(labels).toEqual(['Deny', 'Allow for conversation', 'Allow once'])
    expect(rememberView.getByRole('button', { name: 'Deny' }).className).toContain('ask-btn-ghost')
    expect(
      rememberView.getByRole('button', { name: 'Allow for conversation' }).className
    ).toContain('ask-btn-secondary')
    expect(rememberView.getByRole('button', { name: 'Allow once' }).className).toContain(
      'ask-btn-primary'
    )

    cleanup()

    const cardView = render(() => (
      <SubagentInlineGateCard
        request={{
          id: 'gate:9:k9',
          method: 'confirm',
          title: 'Allow command?',
          message: 'npm test',
        }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    ))
    expect(
      cardView.container.querySelector('.subagent-gate-card pre.subagent-gate-message')?.textContent
    ).toBe('npm test')
    expect(cardView.getByRole('button', { name: 'No' }).className).toContain('ask-btn-secondary')
    expect(cardView.getByRole('button', { name: 'Yes' }).className).toContain('ask-btn-primary')
  })
})
