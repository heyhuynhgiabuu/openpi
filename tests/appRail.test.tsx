import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from '../src/components/TopBar'
import { AppRail, type AppRailProps } from '../src/components/workbench/AppRail'
import type { NotificationItem, SessionListItem } from '../src/lib/ipc'

const [mockItems, setMockItems] = createSignal<NotificationItem[]>([])
const [mockUnread, setMockUnread] = createSignal(0)
const markRead = vi.fn(async () => undefined)
const markAllRead = vi.fn(async () => undefined)

vi.mock('../src/hooks/useNotifications', () => ({
  useNotifications: () => ({
    items: mockItems,
    unreadCount: mockUnread,
    markRead,
    markAllRead,
  }),
}))

afterEach(() => {
  cleanup()
  setMockItems([])
  setMockUnread(0)
  markRead.mockClear()
  markAllRead.mockClear()
})

function makeNotification(id: number, sessionPath: string): NotificationItem {
  return {
    id,
    conversationId: id,
    sessionPath,
    kind: 'finished',
    title: `Session ${id}`,
    reason: null,
    snippet: 'Completed run',
    createdAt: new Date().toISOString(),
    readAt: null,
  }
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

function renderRail(overrides: Partial<AppRailProps> = {}) {
  const props: AppRailProps = {
    sessionsOpen: true,
    homescreenOpen: false,
    attentionCount: 0,
    onToggleSessions: vi.fn(),
    onOpenHome: vi.fn(),
    onOpenSearch: vi.fn(),
    onSelectSession: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides,
  }
  return { props, ...render(() => <AppRail {...props} />) }
}

describe('AppRail', () => {
  it('renders semantic navigation landmark with ordered primary actions and no create buttons', () => {
    const { container, queryByLabelText } = renderRail()
    const nav = container.querySelector('nav.app-rail')
    expect(nav).toBeTruthy()
    expect(nav?.getAttribute('aria-label')).toBe('Primary')
    expect(nav?.getAttribute('role')).toBeNull()

    const topLabels = [...container.querySelectorAll('.app-rail-group:first-child button')].map(
      (btn) => btn.getAttribute('aria-label')
    )
    expect(topLabels).toEqual(['Sessions', 'Home', 'Search', 'Inbox'])

    const bottomLabels = [...container.querySelectorAll('.app-rail-group--bottom button')].map(
      (btn) => btn.getAttribute('aria-label')
    )
    expect(bottomLabels).toEqual(['Settings'])

    expect(queryByLabelText('New session')).toBeNull()
    expect(queryByLabelText('New worktree session')).toBeNull()
  })

  it('activates Home when inactive and is a no-op with active state while on Home', () => {
    const first = renderRail({ homescreenOpen: false })
    const homeInactive = first.getByLabelText('Home')
    expect(homeInactive.getAttribute('aria-current')).toBeNull()
    expect(homeInactive.getAttribute('data-active')).toBeNull()
    fireEvent.click(homeInactive)
    expect(first.props.onOpenHome).toHaveBeenCalledTimes(1)
    first.unmount()

    const second = renderRail({ homescreenOpen: true })
    const homeActive = second.getByLabelText('Home')
    expect(homeActive.getAttribute('aria-current')).toBe('page')
    expect(homeActive.getAttribute('data-active')).toBe('true')
    fireEvent.click(homeActive)
    expect(second.props.onOpenHome).not.toHaveBeenCalled()
  })

  it('wires Sessions toggle, Search command palette, and Settings actions', () => {
    const { props, getByLabelText } = renderRail({ sessionsOpen: false, homescreenOpen: true })
    const sessionsBtn = getByLabelText('Sessions')
    expect(sessionsBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(sessionsBtn)
    fireEvent.click(getByLabelText('Search'))
    fireEvent.click(getByLabelText('Settings'))

    expect(props.onToggleSessions).toHaveBeenCalledTimes(1)
    expect(props.onOpenSearch).toHaveBeenCalledTimes(1)
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1)
    expect(props.onOpenHome).not.toHaveBeenCalled()
  })

  it('renders Sessions attention badge and Inbox unread badge independently with 99+ cap', () => {
    setMockUnread(5)
    const { container, getByLabelText, unmount } = renderRail({ attentionCount: 3 })

    expect(getByLabelText('Sessions, 3 need attention')).toBeTruthy()
    expect(getByLabelText('Inbox, 5 unread')).toBeTruthy()
    expect(container.querySelector('.app-rail-badge--attention')?.textContent).toBe('3')
    expect(container.querySelector('.app-rail-badge--unread')?.textContent).toBe('5')
    unmount()

    setMockUnread(120)
    const capped = renderRail({ attentionCount: 150 })
    expect(capped.container.querySelector('.app-rail-badge--attention')?.textContent).toBe('99+')
    expect(capped.container.querySelector('.app-rail-badge--unread')?.textContent).toBe('99+')
  })

  it('opens the notifications popover from rail Inbox even when sessions panel is collapsed', () => {
    setMockItems([makeNotification(7, 'durable://7')])
    setMockUnread(1)
    const { props, getByLabelText } = renderRail({ sessionsOpen: false })

    fireEvent.click(getByLabelText('Inbox, 1 unread'))
    flush()

    const row = document.querySelector<HTMLButtonElement>('.notification-row')
    expect(row).toBeTruthy()
    if (!row) throw new Error('expected notification row')
    fireEvent.click(row)

    expect(markRead).toHaveBeenCalledWith([7])
    expect(props.onSelectSession).toHaveBeenCalledWith('durable://7')
  })
})

describe('TopBar active-tab Homescreen exit and deduplication', () => {
  it('exits Homescreen without reloading when clicking the active session tab', () => {
    const onSelectSession = vi.fn()
    const onExitHomescreen = vi.fn()
    const sessions = [makeSession('durable://1', 'Alpha'), makeSession('durable://2', 'Beta')]

    const { getByText, queryByLabelText } = render(() => (
      <TopBar
        workspaceName="openpi"
        gitBranch="main"
        sessionName="Alpha"
        isStreaming={false}
        onRenameSession={() => undefined}
        onOpenWorkspace={() => undefined}
        sessions={sessions}
        activeSessionPath="durable://1"
        onSelectSession={onSelectSession}
        onNewSession={() => undefined}
        homescreenOpen={true}
        onExitHomescreen={onExitHomescreen}
      />
    ))

    // Duplicated rail controls are removed from TopBar.
    expect(queryByLabelText('Toggle sessions sidebar')).toBeNull()
    expect(queryByLabelText('Show homescreen')).toBeNull()
    expect(queryByLabelText('Open command palette')).toBeNull()
    expect(queryByLabelText('Customize OpenPi')).toBeNull()

    fireEvent.click(getByText('Alpha'))
    expect(onExitHomescreen).toHaveBeenCalledTimes(1)
    expect(onSelectSession).not.toHaveBeenCalled()
  })

  it('does not reload or call onExitHomescreen when clicking the active tab outside Home', () => {
    const onSelectSession = vi.fn()
    const onExitHomescreen = vi.fn()
    const sessions = [makeSession('durable://1', 'Alpha')]

    const { getByText } = render(() => (
      <TopBar
        workspaceName="openpi"
        gitBranch="main"
        sessionName="Alpha"
        isStreaming={false}
        onRenameSession={() => undefined}
        onOpenWorkspace={() => undefined}
        sessions={sessions}
        activeSessionPath="durable://1"
        onSelectSession={onSelectSession}
        onNewSession={() => undefined}
        homescreenOpen={false}
        onExitHomescreen={onExitHomescreen}
      />
    ))

    fireEvent.click(getByText('Alpha'))
    expect(onExitHomescreen).not.toHaveBeenCalled()
    expect(onSelectSession).not.toHaveBeenCalled()
  })
})
