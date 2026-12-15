import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSidebarChrome } from '../src/app/useSidebarChrome'
import { WorkbenchLayout } from '../src/components/workbench/WorkbenchLayout'
import { useAppKeybindings } from '../src/hooks/useAppKeybindings'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { SessionListItem } from '../src/lib/ipc'

vi.mock('../src/hooks/useSessionActivity', () => ({
  useSessionActivity: () => () => [],
}))

vi.mock('../src/hooks/useNotifications', () => ({
  useNotifications: () => ({
    items: () => [],
    unreadCount: () => 0,
    markRead: vi.fn(async () => undefined),
    markAllRead: vi.fn(async () => undefined),
  }),
}))

vi.mock('../src/components/Homescreen', () => ({
  Homescreen: () => <div data-testid="homescreen">Homescreen</div>,
}))

vi.mock('../src/components/workbench/ConversationWorkspace', () => ({
  ConversationWorkspace: () => <div data-testid="conversation-workspace">Workspace</div>,
}))

vi.mock('../src/components/terminal/TerminalPanel', () => ({
  TerminalPanel: () => <div data-testid="terminal-panel" />,
}))

type LayoutProps = Parameters<typeof WorkbenchLayout>[0]

function setWindowWidth(value: number) {
  Object.defineProperty(window, 'innerWidth', { value, configurable: true })
}

function makeSession(path: string, title: string): SessionListItem {
  return {
    path,
    id: path,
    cwd: '/ws/openpi',
    workspacePath: '/ws/openpi',
    workspaceName: 'openpi',
    title,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    messageCount: 1,
    firstMessage: title,
    parentSessionPath: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    entryCount: 1,
    branchCount: 0,
    lastModel: '',
    active: false,
  }
}

// SAFETY: Homescreen, ConversationWorkspace, and TerminalPanel are mocked above,
// so only the rail/sidebar/layout fields of these props are read during the test.
function stubProps(
  sidebar: ReturnType<typeof useSidebarChrome>,
  opts: {
    homescreenOpen: () => boolean
    setHomescreenOpen: (v: boolean) => void
    sidePanelExpanded: () => boolean
    onSelectSession: (path: string) => void
  }
): LayoutProps {
  const noop = vi.fn()
  const asyncNoop = vi.fn(async () => undefined)
  const sessions = [makeSession('durable://1', 'Alpha'), makeSession('durable://2', 'Beta')]
  return {
    session: {
      sessions,
      workspaces: [
        { path: '/ws/openpi', displayName: 'openpi', lastOpenedAt: null, sessionCount: 2 },
      ],
      selectedWorkspacePath: '/ws/openpi',
      gitStats: null,
      branchLeafId: () => null,
      treeVersion: () => 0,
    },
    fm: {},
    agentReview: { changes: [] },
    layout: { setWorkbenchRef: noop, previewWidth: () => 400, resizePreview: noop },
    memos: {
      activeSessionPath: () => 'durable://1',
      cwd: () => '/ws/openpi',
      workspaceName: () => 'openpi',
      conversationMessages: () => [],
      conversationStreaming: () => false,
      showRemoteSessionBar: () => false,
      promptHistory: () => [],
    },
    archive: {
      pinnedSessions: () => new Set<string>(),
      togglePinSession: noop,
      handleArchiveGroup: noop,
      archivedSessions: () => [],
      loadArchivedSessions: asyncNoop,
      handleUnarchiveSession: asyncNoop,
      handleDeleteArchivedSession: asyncNoop,
    },
    displayPreferences: DEFAULT_DISPLAY_PREFERENCES,
    scrollToMessageId: null,
    navigateToMessage: noop,
    visibleModels: () => [],
    sidebar,
    attentionCount: 2,
    onOpenHome: () => opts.setHomescreenOpen(true),
    onOpenSearch: noop,
    onOpenSettings: noop,
    onSelectSession: opts.onSelectSession,
    onNewSession: noop,
    onRenameSession: noop,
    get homescreenOpen() {
      return opts.homescreenOpen()
    },
    overviewOpen: false,
    sidePanelOpen: false,
    get sidePanelExpanded() {
      return opts.sidePanelExpanded()
    },
    onToggleSidePanelExpanded: noop,
    onCloseSidePanel: noop,
    fileRailOpen: false,
    setFileRailOpen: noop,
    onToggleFileRail: noop,
    changesRailOpen: false,
    setChangesRailOpen: noop,
    onToggleChangesRail: noop,
    terminalOpen: false,
    newTerminalRequest: 0,
    setTerminalOpen: noop,
    setFileSearchOpen: noop,
    setFileFindOpen: noop,
    setGitSyncLabel: noop,
    setGitSyncAction: noop,
    setGitSyncMessage: noop,
    requestDeleteSession: noop,
    onConnectProvider: noop,
    onManageModels: noop,
  } as unknown as LayoutProps
}

beforeEach(() => {
  Object.assign(window, {
    openpi: {
      getPref: vi.fn(async () => null),
      setPref: vi.fn(async () => undefined),
      markAllActivityViewed: vi.fn(async () => undefined),
    },
  })
  setWindowWidth(1600)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderWorkbench(initialHome = false) {
  const [homescreenOpen, setHomescreenOpen] = createSignal(initialHome)
  const [sidePanelExpanded, setSidePanelExpanded] = createSignal(false)
  const onOpenExistingSession = vi.fn(async (_target: { path: string }) => undefined)
  let cleanupKeydown: (() => void) | undefined

  const Harness = () => {
    const sidebar = useSidebarChrome({ sidePanelExpanded })
    const kb = useAppKeybindings({
      customKeybindings: () => ({}),
      setCommandPaletteOpen: () => undefined,
      setTerminalOpen: () => undefined,
      setNewTerminalRequest: () => undefined,
      isSidePanelOpen: () => false,
      onToggleSidePanel: () => undefined,
      onToggleChangesPanel: () => undefined,
      toggleOverviewPanel: () => undefined,
      setFileSearchOpen: () => undefined,
      setFileFindOpen: () => undefined,
      setCustomizationsOpen: () => undefined,
      toggleSidebar: sidebar.toggleCollapsed,
      openFiles: () => [],
      activeFileIdx: () => 0,
      closeFile: () => undefined,
      triggerRename: undefined,
      isStreaming: () => false,
      createNewSession: async () => undefined,
      openWorkspace: async () => undefined,
      openSshWorkspace: () => undefined,
    })
    cleanupKeydown = kb.setupKeydownHandler()

    const onSelectSession = (path: string) => {
      if (homescreenOpen()) setHomescreenOpen(false)
      if (path === 'durable://1') return
      void onOpenExistingSession({ path })
    }

    const layoutProps = stubProps(sidebar, {
      homescreenOpen,
      setHomescreenOpen,
      sidePanelExpanded,
      onSelectSession,
    })
    return <WorkbenchLayout {...layoutProps} />
  }

  return {
    ...render(() => <Harness />),
    homescreenOpen,
    onOpenExistingSession,
    cleanupKeydown: () => cleanupKeydown?.(),
  }
}

describe('WorkbenchLayout + AppRail coexistence', () => {
  it('keeps AppRail mounted across session and Homescreen states and coexists with SessionsPanel', async () => {
    const view = renderWorkbench(false)
    flush()

    const railBefore = view.container.querySelector('nav.app-rail')
    expect(railBefore).toBeTruthy()
    expect(view.container.querySelector('.app-sidebar')).toBeTruthy()
    expect(view.queryByTestId('conversation-workspace')).toBeTruthy()

    fireEvent.click(view.getByLabelText('Home'))
    flush()
    await vi.waitFor(() => expect(view.queryByTestId('homescreen')).toBeTruthy())
    expect(view.container.querySelector('nav.app-rail')).toBe(railBefore)
    expect(view.container.querySelector('.app-sidebar')).toBeTruthy()

    fireEvent.click(view.getByLabelText('Sessions, 2 need attention'))
    flush()
    expect(view.container.querySelector('.app-sidebar')).toBeNull()
    expect(view.queryByTestId('homescreen')).toBeTruthy()
    expect(view.container.querySelector('nav.app-rail')).toBe(railBefore)

    fireEvent.click(view.getByLabelText('Sessions, 2 need attention'))
    flush()
    expect(view.container.querySelector('.app-sidebar')).toBeTruthy()
    expect(view.queryByTestId('homescreen')).toBeTruthy()

    view.cleanupKeydown()
  })

  it('closes Homescreen and selects the session when clicking a session row in the panel', async () => {
    const view = renderWorkbench(true)
    flush()
    await vi.waitFor(() => expect(view.queryByTestId('homescreen')).toBeTruthy())

    fireEvent.click(view.getByText('Beta'))
    flush()
    expect(view.homescreenOpen()).toBe(false)
    expect(view.onOpenExistingSession).toHaveBeenCalledWith({ path: 'durable://2' })
    expect(view.queryByTestId('conversation-workspace')).toBeTruthy()

    view.cleanupKeydown()
  })

  it('toggles only the sessions panel via Cmd+B while Homescreen is open and auto-collapses only the panel', async () => {
    const view = renderWorkbench(true)
    flush()
    await vi.waitFor(() => expect(view.queryByTestId('homescreen')).toBeTruthy())
    expect(view.container.querySelector('.app-sidebar')).toBeTruthy()

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: true, bubbles: true })
    )
    flush()
    expect(view.container.querySelector('.app-sidebar')).toBeNull()
    expect(view.container.querySelector('nav.app-rail')).toBeTruthy()
    expect(view.queryByTestId('homescreen')).toBeTruthy()

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: true, bubbles: true })
    )
    flush()
    expect(view.container.querySelector('.app-sidebar')).toBeTruthy()

    setWindowWidth(1000)
    window.dispatchEvent(new Event('resize'))
    flush()
    expect(view.container.querySelector('.app-sidebar')).toBeNull()
    expect(view.container.querySelector('nav.app-rail')).toBeTruthy()

    view.cleanupKeydown()
  })
})
