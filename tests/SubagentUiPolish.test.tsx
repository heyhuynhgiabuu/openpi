// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush, Show } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileToolRow } from '../src/components/conversation/FileToolRow'
import { SubagentToolRow } from '../src/components/conversation/SubagentToolRow'
import { TurnWorklog } from '../src/components/conversation/TurnWorklog'
import { UserMessage } from '../src/components/conversation/UserMessage'
import { SubagentsBar } from '../src/components/SubagentsBar'
import { SidePanelHeader } from '../src/components/workbench/SidePanelHeader'
import { SubagentComposer } from '../src/components/workbench/SubagentComposer'
import { SubagentPromptCard } from '../src/components/workbench/SubagentPromptCard'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { OpenPiSubagentNode } from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

afterEach(() => cleanup())

describe('Subagents Antigravity UI alignment', () => {
  it('renders expandable disclosure for subagent_list results even without a single conversationId', () => {
    const card: ToolCard = {
      toolCallId: 'list-1',
      toolName: 'subagent_list',
      args: {},
      output: '- watcher (running, conv #42)\n- auditor (stopped, conv #43)',
      streaming: false,
      isError: false,
    }
    const { container } = render(() => <SubagentToolRow card={card} />)
    expect(screen.getByText('Subagents list')).toBeTruthy()
    expect(container.querySelector('details.subagent-reply-disclosure')).toBeTruthy()
    expect(container.textContent).toContain('watcher (running, conv #42)')
  })

  it('hides SubagentsBar when idle with only completed foreground runs, and opens/closes popover on Escape when active', () => {
    const completedFg: OpenPiSubagentNode = {
      taskId: 1,
      kind: 'openpi.subagent.foreground',
      conversationId: 1,
      childConversationIds: [20],
      status: 'completed',
      background: false,
      abortRequested: false,
      preset: 'scout',
      childStatus: 'idle',
    }
    const { container } = render(() => <SubagentsBar subagents={[completedFg]} />)
    expect(container.querySelector('.subagents-bar')).toBeNull()
    cleanup()

    const runningFg: OpenPiSubagentNode = {
      ...completedFg,
      taskId: 2,
      childConversationIds: [21],
      status: 'running',
      childStatus: 'running',
      preset: 'explore',
    }
    const onOpen = vi.fn()
    render(() => <SubagentsBar subagents={[runningFg, completedFg]} onOpenSubagent={onOpen} />)
    const trigger = screen.getByRole('button', { name: /Explore · running/i })
    expect(trigger.hasAttribute('aria-haspopup')).toBe(false)
    fireEvent.click(trigger)
    flush()
    expect(screen.getByRole('region', { name: 'Session subagents' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    flush()
    expect(screen.queryByRole('region', { name: 'Session subagents' })).toBeNull()
  })

  it('renders SubagentToolRow cleanly with collapsible Markdown reply and legacy subagent_run support', () => {
    const onOpen = vi.fn()
    const card: ToolCard = {
      toolCallId: 'c1',
      toolName: 'subagent_run',
      args: { preset: 'advisor', task: 'Review architecture' },
      details: { conversationId: 501, preset: 'advisor', status: 'completed' },
      output: '## Recommendation\n\nLooks **solid**.',
      streaming: false,
      isError: false,
    }
    const { container } = render(() => <SubagentToolRow card={card} onOpenSubSession={onOpen} />)
    expect(container.textContent).not.toContain('subagent run')
    expect(container.textContent).not.toContain('conv #501')
    expect(container.querySelector('pre')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Started.*Review Architecture/i }))
    expect(onOpen).toHaveBeenCalledWith('durable://501')
    expect(screen.getByText('Message from Advisor')).toBeTruthy()
    expect(container.querySelector('details.subagent-reply-disclosure')).toBeTruthy()

    cleanup()
    const titledCard: ToolCard = {
      ...card,
      toolCallId: 'c2',
      toolName: 'subagent',
      args: { title: 'architecture advisor', preset: 'advisor', task: 'Review architecture' },
      details: {
        conversationId: 502,
        title: 'architecture advisor',
        preset: 'advisor',
        status: 'completed',
      },
    }
    render(() => <SubagentToolRow card={titledCard} onOpenSubSession={onOpen} />)
    expect(screen.getByRole('button', { name: /Started.*Architecture Advisor/i })).toBeTruthy()
    expect(screen.getByText('Message from Architecture Advisor (advisor)')).toBeTruthy()
  })

  it('renders background subagent wakeup reports in UserMessage as collapsible disclosure', () => {
    const { container } = render(() => (
      <UserMessage
        message={{
          id: 'm1',
          role: 'user',
          text: '[Background subagent "watcher" completed]\n\nAll tests passed.',
          toolCards: [],
        }}
      />
    ))
    expect(container.querySelector('.user-bubble')).toBeNull()
    expect(screen.getByText('Message from Watcher')).toBeTruthy()
    expect(container.textContent).toContain('All tests passed.')
  })

  it('renders FileToolRow with basename and #Lstart-end line range', () => {
    const card: ToolCard = {
      toolCallId: 'r1',
      toolName: 'read',
      args: { path: 'electron/pi/durable/subagents.ts', offset: 1, limit: 112 },
      output: 'const x = 1',
      streaming: false,
      isError: false,
    }
    render(() => <FileToolRow card={card} />)
    expect(screen.getByText('Analyzed')).toBeTruthy()
    expect(screen.getByText('subagents.ts')).toBeTruthy()
    expect(screen.getByText('#L1-112')).toBeTruthy()
  })

  it('renders SubagentPromptCard as native details and SubagentComposer active for background / status footer for foreground', async () => {
    const onSend = vi.fn(async () => ({
      sent: true,
      conversationId: 42,
      mode: 'followUp' as const,
    }))
    const { container } = render(() => (
      <>
        <SubagentPromptCard text={'First line prompt\nSecond detail'} />
        <SubagentComposer
          childConversationId={42}
          label="watcher"
          preset="explore"
          canMessage={true}
          isWorking={false}
          onSendMessage={onSend}
        />
      </>
    ))
    expect(container.querySelector('details.subagent-parent-prompt')).toBeTruthy()
    expect(screen.getByText('Message from Parent Agent')).toBeTruthy()

    expect(screen.getByText('Explore')).toBeTruthy()
    const input = screen.getByLabelText('Message watcher')
    fireEvent.input(input, { target: { value: 'check lint' } })
    flush()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(42, 'check lint', 'followUp')

    cleanup()
    const fg = render(() => (
      <SubagentComposer
        childConversationId={43}
        label="scout"
        preset="scout"
        canMessage={false}
        isWorking={false}
        disabledReason="Foreground subagent"
      />
    ))
    expect(screen.getByText('Scout')).toBeTruthy()
    expect(screen.getByText('Foreground subagent')).toBeTruthy()
    expect(fg.container.textContent?.toLowerCase()).not.toContain('read-only')
  })

  it('omits nested ToolCallGroup fold header when TurnWorklog has a single rail segment', () => {
    const cards: ToolCard[] = [
      {
        toolCallId: 's1',
        toolName: 'subagent',
        args: { preset: 'scout', task: 'one' },
        details: { conversationId: 10 },
        output: '',
        streaming: false,
        isError: false,
      },
      {
        toolCallId: 's2',
        toolName: 'subagent',
        args: { preset: 'explore', task: 'two' },
        details: { conversationId: 11 },
        output: '',
        streaming: false,
        isError: false,
      },
    ]
    const { container } = render(() => (
      <TurnWorklog
        segments={[{ id: 'rail-1', kind: 'rail', cards }]}
        hasFinalText={false}
        durationMs={12_000}
        agentStreaming={false}
        shouldShimmerTool={() => false}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    expect(container.querySelector('.turn-worklog-toggle')).toBeTruthy()
    expect(container.querySelector('.tool-group-summary')).toBeNull()
  })

  it('marks non-streaming SubagentToolRow with stale running status as aborted rather than spinning forever', () => {
    const card: ToolCard = {
      toolCallId: 'aborted-1',
      toolName: 'subagent',
      args: { preset: 'explore', task: 'Interrupted task' },
      details: { conversationId: 600, preset: 'explore', status: 'running' },
      output: 'aborted',
      streaming: false,
      isError: false,
    }
    const { container } = render(() => <SubagentToolRow card={card} />)
    expect(container.querySelector('.subagent-launch-icon.is-running')).toBeNull()
    expect(
      container.querySelector('[data-component="subagent-tool"]')?.getAttribute('data-status')
    ).toBe('aborted')
  })

  it('resets keyed SubagentComposer draft on child switch and shows Stop in composer bar for active background subagent', () => {
    const [childId, setChildId] = createSignal(42)
    const onStop = vi.fn()
    render(() => (
      <Show when={childId()} keyed>
        {(id) => (
          <SubagentComposer
            childConversationId={id}
            label={`agent-${id}`}
            canMessage={true}
            isWorking={false}
            canStop={true}
            stopping={false}
            onStop={onStop}
            onSendMessage={async () => ({ sent: true, conversationId: id, mode: 'followUp' })}
          />
        )}
      </Show>
    ))

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onStop).toHaveBeenCalledTimes(1)

    const inputA = screen.getByLabelText('Message agent-42') as HTMLTextAreaElement
    fireEvent.input(inputA, { target: { value: 'draft for A' } })
    flush()
    expect(inputA.value).toBe('draft for A')

    setChildId(99)
    flush()
    const inputB = screen.getByLabelText('Message agent-99') as HTMLTextAreaElement
    expect(inputB.value).toBe('')
  })

  it('renders Toggle subagents list button inside SidePanelHeader tab actions', () => {
    const onToggleRail = vi.fn()
    render(() => (
      <SidePanelHeader
        files={['openpi-subagent://101']}
        activeIndex={0}
        expanded={false}
        showSubagentRailToggle={true}
        subagentRailOpen={false}
        onSelect={vi.fn()}
        onCloseTab={vi.fn()}
        onNewTab={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleSubagentRail={onToggleRail}
        onCloseSidePanel={vi.fn()}
      />
    ))
    fireEvent.click(screen.getByRole('button', { name: 'Toggle subagents list' }))
    expect(onToggleRail).toHaveBeenCalledTimes(1)
  })
})
