import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildNarrativeChunks } from '../src/components/conversation/TurnWorklog'
import { TopBar } from '../src/components/TopBar'
import { RightPanelOverview } from '../src/components/workbench/RightPanelOverview'
import { SessionSubHeader } from '../src/components/workbench/SessionSubHeader'
import type { OpenPiSubagentNode, SessionHistoryMessage } from '../src/lib/ipc'

afterEach(() => cleanup())

function makeSubagent(
  index: number,
  overrides: Partial<OpenPiSubagentNode> = {}
): OpenPiSubagentNode {
  return {
    taskId: index + 1,
    kind: 'openpi.subagent.run',
    conversationId: 10,
    childConversationIds: [100 + index],
    status: 'sleeping',
    childStatus: 'idle',
    background: false,
    abortRequested: false,
    name: `Subagent #${index}`,
    ...overrides,
  }
}

describe('PR B surface polish (TopBar, SessionSubHeader & RightPanelOverview)', () => {
  it('keeps TopBar free of session chrome and wires panel toggles in SessionSubHeader', () => {
    const onToggleOverview = vi.fn()
    const onToggleRightPanel = vi.fn()

    const { container } = render(() => (
      <>
        <TopBar
          sessionName="Untitled session"
          onRenameSession={vi.fn()}
          sessionTabs={[]}
          activeSurface={{ type: 'home' }}
          onSelectHome={vi.fn()}
          onSelectSession={vi.fn()}
          onCloseTab={vi.fn()}
          onNewSession={vi.fn()}
        />
        <SessionSubHeader
          workspaceName="openpi"
          workspacePath="/ws/openpi"
          gitBranch="main"
          sessionName="Untitled session"
          activeSessionPath={null}
          onRename={vi.fn()}
          onOpenWorkspace={vi.fn()}
          onNewSession={vi.fn()}
          overviewOpen={true}
          onToggleOverview={onToggleOverview}
          rightPanelOpen={false}
          onToggleRightPanel={onToggleRightPanel}
        />
      </>
    ))

    expect(container.querySelector('.topbar-sep')).toBeNull()
    expect(screen.getByText('openpi')).toBeTruthy()

    // The terminal opens from the Overview card, ⌘J and the command palette, not the header.
    expect(screen.queryByRole('button', { name: /Toggle terminal/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Toggle Overview Panel/i }))
    fireEvent.click(screen.getByRole('button', { name: /Toggle Side Panel/i }))
    expect(onToggleOverview).toHaveBeenCalledTimes(1)
    expect(onToggleRightPanel).toHaveBeenCalledTimes(1)
  })

  it('orders completed subagents newest-first, paginates to 12, renders bg pill, and opens Terminal', async () => {
    const onOpenTerminal = vi.fn()
    const subagents: OpenPiSubagentNode[] = [
      makeSubagent(0, {
        status: 'running',
        childStatus: 'running',
        background: true,
        name: 'Live BG Worker',
      }),
      ...Array.from({ length: 14 }, (_, i) => makeSubagent(i + 1, { name: `Done #${i + 1}` })),
    ]

    render(() => (
      <RightPanelOverview
        changeCount={2}
        reviewChangeCount={1}
        subagents={subagents}
        onOpenReview={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenChanges={vi.fn()}
        onOpenHistory={vi.fn()}
        onOpenFileSearch={vi.fn()}
        onOpenTerminal={onOpenTerminal}
        onOpenSubagent={vi.fn()}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /^Terminal$/i }))
    expect(onOpenTerminal).toHaveBeenCalledTimes(1)

    expect(screen.getByText('Live BG Worker')).toBeTruthy()
    expect(screen.getByText('bg')).toBeTruthy()

    // Newest-first: Done #14..#3 visible initially; Done #1 and Done #2 behind "Show 2 more"
    expect(screen.getByText('Done #14')).toBeTruthy()
    expect(screen.getByText('Done #3')).toBeTruthy()
    expect(screen.queryByText('Done #1')).toBeNull()

    const showMore = screen.getByRole('button', { name: /Show 2 more/i })
    fireEvent.click(showMore)
    await Promise.resolve()
    expect(screen.getByText('Done #1')).toBeTruthy()
  })

  it('interleaves mid-turn narrative text outside collapsed work chunks with per-chunk durationMs', () => {
    const tool = (toolCallId: string, toolName = 'read') => ({
      toolCallId,
      toolName,
      output: 'ok',
      isError: false,
      streaming: false,
      args: {},
    })
    const messages: SessionHistoryMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: 'Found the root cause.',
        durationMs: 3_000,
        toolCards: [tool('c1')],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: 'Applied the fix.',
        durationMs: 4_500,
        toolCards: [tool('c2', 'edit')],
      },
      {
        id: 'm3',
        role: 'assistant',
        text: '',
        durationMs: 1_500,
        toolCards: [tool('c3', 'bash')],
      },
    ]

    const chunks = buildNarrativeChunks(messages)
    expect(chunks.map((c) => c.kind)).toEqual(['work', 'text', 'work', 'text', 'work'])
    expect(chunks[0]).toMatchObject({
      kind: 'work',
      id: 'work:rail-c1',
      durationMs: 3_000,
      followedByText: true,
    })
    expect(chunks[1]).toMatchObject({ kind: 'text', id: 'm1', content: 'Found the root cause.' })
    expect(chunks[2]).toMatchObject({
      kind: 'work',
      id: 'work:rail-c2',
      durationMs: 4_500,
      followedByText: true,
    })
    expect(chunks[3]).toMatchObject({ kind: 'text', id: 'm2', content: 'Applied the fix.' })
    expect(chunks[4]).toMatchObject({
      kind: 'work',
      id: 'work:rail-c3',
      durationMs: 1_500,
      followedByText: false,
    })
  })
})
