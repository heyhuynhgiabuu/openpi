// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush, Show } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { conversationIdOf, taskIdOf } from '../electron/pi/durable/ids'
import { projectSubagents } from '../electron/pi/durable/viewSubagentProjection'
import { FileToolRow } from '../src/components/conversation/FileToolRow'
import { SubagentToolRow } from '../src/components/conversation/SubagentToolRow'
import { TurnWorklog } from '../src/components/conversation/TurnWorklog'
import { UserMessage } from '../src/components/conversation/UserMessage'
import { SubagentsBar } from '../src/components/SubagentsBar'
import { SubagentComposer } from '../src/components/workbench/SubagentComposer'
import { SubagentInspectorHeader } from '../src/components/workbench/SubagentInspectorHeader'
import { SubagentPromptCard } from '../src/components/workbench/SubagentPromptCard'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { OpenPiConversationEntry, OpenPiSubagentNode } from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

afterEach(() => cleanup())

describe('Subagents projection & Antigravity UI alignment', () => {
  it('reconciles stale running foreground runs absent from TaskGraph to aborted and supports legacy subagent_run entries', () => {
    const entries: OpenPiConversationEntry[] = [
      {
        id: 10,
        kind: 'pi.assistant',
        timestamp: 1_000,
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'legacy-1',
            name: 'subagent_run',
            arguments: { preset: 'scout', task: 'Check legacy transcript' },
          },
        ],
      },
      {
        id: 11,
        kind: 'pi.toolResult',
        timestamp: 2_000,
        role: 'toolResult',
        toolCallId: 'legacy-1',
        toolName: 'subagent_run',
        content: 'done',
        details: { conversationId: 888 },
      },
    ]

    const projected = projectSubagents(
      1,
      { tasks: {} },
      {
        agents: {},
        foregroundRuns: {
          '55': {
            taskId: taskIdOf(55),
            conversationId: conversationIdOf(777),
            preset: 'reviewer',
            taskPreview: 'Aborted mid-run',
            status: 'running',
            startedAt: 1_500,
          },
        },
      },
      entries
    )

    const ghost = projected.find((n) => n.childConversationIds[0] === 777)
    expect(ghost?.status).toBe('aborted')
    expect(ghost?.preset).toBe('reviewer')

    const legacy = projected.find((n) => n.childConversationIds[0] === 888)
    expect(legacy?.status).toBe('completed')
    expect(legacy?.preset).toBe('scout')
    expect(legacy?.taskPreview).toBe('Check legacy transcript')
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
    const trigger = screen.getByRole('button', { name: /explore · running/i })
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

    fireEvent.click(screen.getByRole('button', { name: /Started.*advisor/i }))
    expect(onOpen).toHaveBeenCalledWith('durable://501')
    expect(screen.getByText('Message from advisor')).toBeTruthy()
    expect(container.querySelector('details.subagent-reply-disclosure')).toBeTruthy()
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
    expect(screen.getByText('Message from watcher')).toBeTruthy()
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

  it('renders SubagentPromptCard as native details and SubagentComposer active for background / read-only for foreground', async () => {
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

    const input = screen.getByLabelText('Message watcher')
    fireEvent.input(input, { target: { value: 'check lint' } })
    flush()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(42, 'check lint', 'followUp')

    cleanup()
    render(() => (
      <SubagentComposer
        childConversationId={43}
        label="scout"
        preset="scout"
        canMessage={false}
        isWorking={false}
        disabledReason="Foreground subagent · read-only"
      />
    ))
    expect(screen.getByText('Foreground subagent · read-only')).toBeTruthy()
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

  it('resets keyed SubagentComposer draft on child switch and shows Stop for idle background header', () => {
    const [childId, setChildId] = createSignal(42)
    const onStop = vi.fn()
    render(() => (
      <>
        <SubagentInspectorHeader
          title="watcher"
          titleTooltip="watcher"
          isWorking={false}
          isFailed={false}
          isBackground={true}
          canStop={true}
          stopping={false}
          isFullView={false}
          hasRail={false}
          railOpen={false}
          onStop={onStop}
          onToggleFullView={() => undefined}
          onToggleRail={() => undefined}
        />
        <Show when={childId()} keyed>
          {(id) => (
            <SubagentComposer
              childConversationId={id}
              label={`agent-${id}`}
              canMessage={true}
              isWorking={false}
              onSendMessage={async () => ({ sent: true, conversationId: id, mode: 'followUp' })}
            />
          )}
        </Show>
      </>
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
})
