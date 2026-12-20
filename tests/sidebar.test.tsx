import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../src/components/sidebar/Sidebar'

vi.mock('../src/hooks/useSessionActivity', () => ({
  useSessionActivity: () => () => [],
}))

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  // SAFETY: the component only touches the pref + activity bridges.
  Object.assign(window, {
    openpi: {
      getPref: vi.fn(async () => null),
      setPref: vi.fn(async () => undefined),
      markAllActivityViewed: vi.fn(async () => undefined),
    },
  })
  const props = {
    sessions: [],
    workspaces: [],
    activeSessionPath: null,
    pinnedSessions: new Set<string>(),
    width: 260,
    collapsed: false,
    onResize: vi.fn(),
    onResizeEnd: vi.fn(),
    onSelectSession: vi.fn(),
    onNewSession: vi.fn(),
    onNewWorktreeSession: vi.fn(),
    onPinSession: vi.fn(),
    onArchiveSession: vi.fn(),
    onRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    archive: {
      archivedSessions: createSignal([])[0],
      loadArchivedSessions: vi.fn(async () => undefined),
      handleUnarchiveSession: vi.fn(async () => undefined),
      handleDeleteArchivedSession: vi.fn(async () => undefined),
    },
    ...overrides,
  }
  return { props, ...render(() => <Sidebar {...props} />) }
}

describe('Sidebar header and new-session row', () => {
  it('keeps the header to search + view options and puts New session in its own row', () => {
    const { container } = renderSidebar()
    const header = [...container.querySelectorAll('.sidebar-header-actions > button')].map(
      (button) => button.getAttribute('aria-label')
    )
    expect(header).toEqual(['Toggle session search', 'View options'])
    const newRow = [...container.querySelectorAll('.sidebar-new-row button')].map((button) =>
      button.getAttribute('aria-label')
    )
    expect(newRow).toEqual(['New session', 'New worktree session'])
    expect(container.querySelector('.sidebar-collapse')).toBeNull()
  })

  it('renders nothing when collapsed instead of a collapsed SidebarRail fallback', () => {
    const { container, queryByLabelText } = renderSidebar({ collapsed: true })
    expect(container.querySelector('.app-sidebar')).toBeNull()
    expect(container.querySelector('.sidebar-rail')).toBeNull()
    expect(queryByLabelText('New session')).toBeNull()
    expect(queryByLabelText('New worktree session')).toBeNull()
  })

  it('opens the search field from the header and from /resume', () => {
    const { container, getByLabelText, unmount } = renderSidebar()
    expect(container.querySelector('.sidebar-search-input')).toBeNull()
    fireEvent.click(getByLabelText('Toggle session search'))
    flush()
    expect(container.querySelector('.sidebar-search-input')).toBeTruthy()
    fireEvent.click(getByLabelText('Toggle session search'))
    flush()
    expect(container.querySelector('.sidebar-search-input')).toBeNull()
    document.dispatchEvent(new CustomEvent('openpi:focus-sidebar-search'))
    flush()
    expect(container.querySelector('.sidebar-search-input')).toBeTruthy()
    unmount()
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

  it('exposes reactive ARIA bounds on its resize separator', () => {
    const [width, setWidth] = createSignal(260)
    const props = {
      sessions: [],
      workspaces: [],
      activeSessionPath: null,
      pinnedSessions: new Set<string>(),
      get width() {
        return width()
      },
      collapsed: false,
      onResize: vi.fn(),
      onResizeEnd: vi.fn(),
      onSelectSession: vi.fn(),
      onNewSession: vi.fn(),
      onNewWorktreeSession: vi.fn(),
      onPinSession: vi.fn(),
      onArchiveSession: vi.fn(),
      onRenameSession: vi.fn(),
      onDeleteSession: vi.fn(),
      archive: {
        archivedSessions: createSignal([])[0],
        loadArchivedSessions: vi.fn(async () => undefined),
        handleUnarchiveSession: vi.fn(async () => undefined),
        handleDeleteArchivedSession: vi.fn(async () => undefined),
      },
    }
    Object.assign(window, {
      openpi: {
        getPref: vi.fn(async () => null),
        setPref: vi.fn(async () => undefined),
        markAllActivityViewed: vi.fn(async () => undefined),
      },
    })
    const { getByRole, unmount } = render(() => <Sidebar {...props} />)
    try {
      const handle = getByRole('separator', { name: 'Resize sessions sidebar' })
      expect(handle.getAttribute('aria-valuenow')).toBe('260')
      expect(handle.getAttribute('aria-valuemin')).toBe('200')
      expect(handle.getAttribute('aria-valuemax')).toBe('400')

      setWidth(320)
      flush()
      expect(handle.getAttribute('aria-valuenow')).toBe('320')
    } finally {
      unmount()
    }
  })
})
