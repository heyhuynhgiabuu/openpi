import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../src/components/sidebar/Sidebar'

vi.mock('../src/hooks/useSessionActivity', () => ({
  useSessionActivity: () => () => [],
}))

vi.mock('../src/components/sidebar/NotificationInbox', () => ({
  NotificationInbox: () => <button type="button" aria-label="Notifications" />,
}))

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const props = {
    sessions: [],
    workspaces: [],
    activeSessionPath: null,
    pinnedSessions: new Set<string>(),
    width: 260,
    collapsed: false,
    onToggleCollapsed: vi.fn(),
    onResize: vi.fn(),
    onResizeEnd: vi.fn(),
    onSelectSession: vi.fn(),
    onNewSession: vi.fn(),
    onNewWorktreeSession: vi.fn(),
    onPinSession: vi.fn(),
    onArchiveSession: vi.fn(),
    onRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    ...overrides,
  }
  return { props, ...render(() => <Sidebar {...props} />) }
}

describe('Sidebar header actions', () => {
  it('puts new session, new worktree, and inbox in one header row', () => {
    const { container } = renderSidebar()
    const labels = [...container.querySelectorAll('.sidebar-header-actions > button')].map(
      (button) => button.getAttribute('aria-label')
    )
    expect(labels).toEqual(['New session', 'New worktree session', 'Notifications'])
    // Collapse moved to the TopBar sidebar toggle.
    expect(container.querySelector('.sidebar-collapse')).toBeNull()
    expect(container.querySelector('.sidebar-actions')).toBeNull()
  })

  it('wires the header icon buttons to their actions', () => {
    const { props, getByLabelText } = renderSidebar()
    fireEvent.click(getByLabelText('New session'))
    fireEvent.click(getByLabelText('New worktree session'))
    expect(props.onNewSession).toHaveBeenCalledTimes(1)
    expect(props.onNewWorktreeSession).toHaveBeenCalledTimes(1)
  })

  it('omits the worktree action when it is not available', () => {
    const { queryByLabelText } = renderSidebar({ onNewWorktreeSession: undefined })
    expect(queryByLabelText('New worktree session')).toBeNull()
  })
})
