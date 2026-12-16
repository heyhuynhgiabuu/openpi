import { diffRevisions, encoder, type JsonValue } from '@earendil-works/chord/delta'
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NewTabLauncher } from '../src/components/workbench/NewTabLauncher'
import { RightPanelOverview } from '../src/components/workbench/RightPanelOverview'
import { SideQuestionTab } from '../src/components/workbench/SideQuestionTab'
import { SubagentInspectorTab } from '../src/components/workbench/SubagentInspectorTab'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type {
  ConversationViewPatch,
  OpenPiConversationView,
  OpenPiSubagentNode,
  SideQuestionEvent,
} from '../src/lib/ipc'

afterEach(() => {
  cleanup()
})

const sampleSubagents: OpenPiSubagentNode[] = [
  {
    taskId: 1,
    kind: 'openpi.subagent.run',
    conversationId: 10,
    childConversationIds: [101],
    status: 'running',
    childStatus: 'running',
    background: true,
    abortRequested: false,
    name: 'ADE Architecture Advisor',
  },
  {
    taskId: 2,
    kind: 'openpi.subagent.run',
    conversationId: 10,
    childConversationIds: [102],
    status: 'sleeping',
    childStatus: 'idle',
    background: false,
    abortRequested: false,
    name: 'Codebase Mapper',
  },
]

describe('RightPanelOverview', () => {
  it('renders workspace actions, flat working-first subagents list, and fires callbacks', () => {
    const onOpenReview = vi.fn()
    const onOpenFiles = vi.fn()
    const onOpenChanges = vi.fn()
    const onOpenHistory = vi.fn()
    const onOpenFileSearch = vi.fn()
    const onOpenSubagent = vi.fn()

    const { container } = render(() => (
      <RightPanelOverview
        changeCount={3}
        reviewChangeCount={2}
        subagents={sampleSubagents}
        onOpenReview={onOpenReview}
        onOpenFiles={onOpenFiles}
        onOpenChanges={onOpenChanges}
        onOpenHistory={onOpenHistory}
        onOpenFileSearch={onOpenFileSearch}
        onOpenSubagent={onOpenSubagent}
      />
    ))

    expect(screen.queryByText('Working')).toBeNull()
    expect(screen.queryByText('Completed')).toBeNull()
    const subagentRows = Array.from(container.querySelectorAll('.rp-overview-subagent-name')).map(
      (el) => el.textContent
    )
    expect(subagentRows).toEqual(['ADE Architecture Advisor', 'Codebase Mapper'])

    fireEvent.click(screen.getByRole('button', { name: /Review/i }))
    fireEvent.click(screen.getByRole('button', { name: /^Files$/i }))
    fireEvent.click(screen.getByRole('button', { name: /Changes/i }))
    fireEvent.click(screen.getByRole('button', { name: /History/i }))
    fireEvent.click(screen.getByLabelText('Quick open file'))
    fireEvent.click(screen.getByRole('button', { name: /ADE Architecture Advisor/i }))

    expect(onOpenReview).toHaveBeenCalledTimes(1)
    expect(onOpenFiles).toHaveBeenCalledTimes(1)
    expect(onOpenChanges).toHaveBeenCalledTimes(1)
    expect(onOpenHistory).toHaveBeenCalledTimes(1)
    expect(onOpenFileSearch).toHaveBeenCalledTimes(1)
    expect(onOpenSubagent).toHaveBeenCalledWith(101)
  })

  it('renders a Browser item that opens the Browser tab, and honors the visibility toggle', () => {
    const onOpenBrowser = vi.fn()
    const base = {
      changeCount: 0,
      reviewChangeCount: 0,
      subagents: [],
      onOpenReview: vi.fn(),
      onOpenFiles: vi.fn(),
      onOpenChanges: vi.fn(),
      onOpenHistory: vi.fn(),
      onOpenFileSearch: vi.fn(),
      onOpenSubagent: vi.fn(),
    }

    const shown = render(() => <RightPanelOverview {...base} onOpenBrowser={onOpenBrowser} />)
    fireEvent.click(screen.getByRole('button', { name: /^Browser$/i }))
    expect(onOpenBrowser).toHaveBeenCalledTimes(1)
    shown.unmount()

    render(() => (
      <RightPanelOverview
        {...base}
        onOpenBrowser={onOpenBrowser}
        visibleSections={{ browser: false }}
      />
    ))
    expect(screen.queryByRole('button', { name: /^Browser$/i })).toBeNull()
  })
})

describe('NewTabLauncher', () => {
  it('filters actions and subagents, triggers first match on Enter, and falls back to file search', async () => {
    const onOpenReview = vi.fn()
    const onOpenFileSearch = vi.fn()
    const onOpenSubagent = vi.fn()

    render(() => (
      <NewTabLauncher
        subagents={sampleSubagents}
        changeCount={1}
        reviewChangeCount={0}
        onOpenReview={onOpenReview}
        onOpenFileSearch={onOpenFileSearch}
        onOpenFiles={vi.fn()}
        onOpenChanges={vi.fn()}
        onOpenHistory={vi.fn()}
        onOpenSubagent={onOpenSubagent}
      />
    ))

    const input = screen.getByLabelText('Filter new tab actions')
    fireEvent.input(input, { target: { value: 'advisor' } })
    await Promise.resolve()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpenSubagent).toHaveBeenCalledWith(101)

    fireEvent.input(input, { target: { value: 'nonexistent-query-xyz' } })
    await Promise.resolve()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpenFileSearch).toHaveBeenCalledTimes(1)
  })
})

describe('SubagentInspectorTab', () => {
  it('subscribes to child view, omits redundant header, and renders rail when railOpen is true', async () => {
    const patchHandlers: Array<(patch: ConversationViewPatch) => void> = []
    const subscribeConversationView = vi.fn(async () => undefined)
    const unsubscribeConversationView = vi.fn(async () => undefined)
    const onSelectSubagent = vi.fn()

    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        subscribeConversationView,
        unsubscribeConversationView,
        onConversationViewPatch: (cb: (patch: ConversationViewPatch) => void) => {
          patchHandlers.push(cb)
          return () => {
            const idx = patchHandlers.indexOf(cb)
            if (idx >= 0) patchHandlers.splice(idx, 1)
          }
        },
        loadOlderConversationEntries: vi.fn(),
      },
    })

    const { container } = render(() => (
      <SubagentInspectorTab
        childConversationId={101}
        activeParentConversationId={10}
        subagents={sampleSubagents}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        railOpen={true}
        onSelectSubagent={onSelectSubagent}
        onOpenFile={vi.fn()}
      />
    ))

    await Promise.resolve()
    expect(subscribeConversationView).toHaveBeenCalledWith(101)
    expect(container.querySelector('.subagent-inspector-header')).toBeNull()
    expect(screen.queryByRole('button', { name: /Full View/i })).toBeNull()

    const snapshot: OpenPiConversationView = {
      conversationId: 101,
      sessionId: 'sub-101',
      sessionName: 'Advisor',
      cwd: '/tmp/repo',
      status: 'idle',
      model: null,
      thinkingLevel: 'off',
      entries: [
        { id: 1, kind: 'message', role: 'user', content: 'Audit PR 3', timestamp: 1000 },
        { id: 2, kind: 'message', role: 'assistant', content: 'Looks solid.', timestamp: 2500 },
      ],
      hasMoreBefore: false,
      beforeEntryId: null,
      live: { tools: [], nestedTools: [], compactions: [] },
      queue: { steering: [], followUp: [] },
      subagents: [],
    }
    const basePatch: ConversationViewPatch = {
      conversationId: 101,
      seq: 0,
      isBase: true,
      ops: encoder().encode(diffRevisions(null, snapshot as unknown as JsonValue)),
    }
    for (const handler of patchHandlers) handler(basePatch)

    expect(await screen.findByText('Audit PR 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Codebase Mapper/i }))
    expect(onSelectSubagent).toHaveBeenCalledWith(102)
  })

  it('skips subscribing when childConversationId equals activeParentConversationId', async () => {
    const subscribeConversationView = vi.fn(async () => undefined)
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        subscribeConversationView,
        unsubscribeConversationView: vi.fn(async () => undefined),
        onConversationViewPatch: () => () => {},
        loadOlderConversationEntries: vi.fn(),
      },
    })

    render(() => (
      <SubagentInspectorTab
        childConversationId={101}
        activeParentConversationId={101}
        subagents={sampleSubagents}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
        onSelectSubagent={vi.fn()}
        onOpenFile={vi.fn()}
      />
    ))

    await Promise.resolve()
    expect(subscribeConversationView).not.toHaveBeenCalled()
    expect(screen.getByText('Viewing this subagent in the main conversation.')).toBeTruthy()
  })
})

describe('SideQuestionTab', () => {
  it('auto-submits pendingQuestion from /btw and renders streamed response', async () => {
    const listeners: Array<(ev: SideQuestionEvent) => void> = []
    const ask = vi.fn(async ({ requestId }: { requestId: string }) => {
      for (const cb of listeners) {
        cb({ type: 'delta', requestId, delta: 'Pure context answer' })
        cb({ type: 'done', requestId, text: 'Pure context answer' })
      }
      return { started: true }
    })
    const onConsumePendingQuestion = vi.fn()

    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        sideQuestion: {
          ask,
          abort: vi.fn(async () => ({ aborted: true })),
          onEvent: (cb: (ev: SideQuestionEvent) => void) => {
            listeners.push(cb)
            return () => {}
          },
        },
        fff: {
          fileSearch: vi.fn(async () => []),
        },
      },
    })

    render(() => (
      <SideQuestionTab
        cwd="/tmp/repo"
        pendingQuestion="Why does X happen?"
        onConsumePendingQuestion={onConsumePendingQuestion}
        onOpenFile={vi.fn()}
      />
    ))

    await Promise.resolve()
    expect(onConsumePendingQuestion).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Why does X happen?')).toBeTruthy()
  })
})
