import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../src/components/sidebar/Sidebar'
import type { ArchivedSessionItem, SessionListItem } from '../src/lib/ipc'

vi.mock('../src/hooks/useSessionActivity', () => ({
  useSessionActivity: () => () => [],
}))
vi.mock('../src/components/sidebar/NotificationInbox', () => ({
  NotificationInbox: () => <button type="button" aria-label="Notifications" />,
}))

let seq = 0
function session(partial: Partial<SessionListItem> = {}): SessionListItem {
  seq += 1
  return {
    path: `/s/${seq}.jsonl`,
    id: `id${seq}`,
    cwd: '/ws/a',
    workspacePath: '/ws/a',
    workspaceName: 'alpha',
    title: `Session ${seq}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    messageCount: 1,
    firstMessage: '',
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
    ...partial,
  }
}

function renderSidebar(opts: {
  prefs?: Map<string, string>
  archived?: ArchivedSessionItem[]
  sessions?: SessionListItem[]
  loadArchivedSessions?: () => Promise<void>
}) {
  const prefs = opts.prefs ?? new Map<string, string>()
  // SAFETY: the component only touches the pref/activity bridges.
  Object.assign(window, {
    openpi: {
      getPref: vi.fn(async (key: string) => prefs.get(key) ?? null),
      setPref: vi.fn(async (key: string, value: string) => {
        prefs.set(key, value)
      }),
      markAllActivityViewed: vi.fn(async () => undefined),
    },
  })
  const props = {
    sessions: opts.sessions ?? [],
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
    archive: {
      archivedSessions: createSignal(opts.archived ?? [])[0],
      loadArchivedSessions: opts.loadArchivedSessions ?? vi.fn(async () => undefined),
      handleUnarchiveSession: vi.fn(async () => undefined),
      handleDeleteArchivedSession: vi.fn(async () => undefined),
    },
  }
  return { props, prefs, ...render(() => <Sidebar {...props} />) }
}

async function openViewMenu(container: HTMLElement) {
  const trigger = container.querySelector('button[aria-label="View options"]')
  if (!trigger) throw new Error('view-menu trigger not rendered')
  fireEvent.click(trigger)
  flush()
  await Promise.resolve()
  const popovers = document.querySelectorAll('.view-menu-popover')
  const popover = popovers[popovers.length - 1]
  if (!popover) throw new Error('view menu popover not rendered')
  return popover
}

describe('Sidebar View menu', () => {
  it('group and sort radios write the right prefs and update the checked state', async () => {
    const { prefs, container } = renderSidebar({ sessions: [session()] })
    const popover = await openViewMenu(container)

    const checked = popover.querySelector(
      '[role="radiogroup"][aria-label="Group by"] [data-checked]'
    )
    expect(checked?.textContent).toBe('Workspace')

    const options = [...popover.querySelectorAll('.view-menu-option')]
    const byLabel = (label: string) => {
      const el = options.find((o) => o.textContent === label)
      if (!el) throw new Error(`option ${label} not rendered`)
      return el
    }
    fireEvent.click(byLabel('Time'))
    flush()
    expect(prefs.get('sidebar.group_by')).toBe('time')
    fireEvent.click(byLabel('Created'))
    flush()
    expect(prefs.get('sidebar.sort_by')).toBe('created')
    expect(byLabel('Created').getAttribute('aria-checked')).toBe('true')
  })

  it('an invalid persisted pref falls back to the default', async () => {
    const prefs = new Map([
      ['sidebar.group_by', 'bogus'],
      ['sidebar.sort_by', 'bogus'],
    ])
    const { container } = renderSidebar({ prefs })
    flush()
    await Promise.resolve()
    const popover = await openViewMenu(container)
    const checked = [...popover.querySelectorAll('.view-menu-option[data-checked]')].map(
      (el) => el.textContent
    )
    expect(checked).toEqual(['Workspace', 'Last updated'])
  })

  it('"Archived sessions" enters archived mode and loads the archived list', async () => {
    const loadArchivedSessions = vi.fn(async () => undefined)
    const { container } = renderSidebar({
      archived: [
        {
          archivedPath: '/s/a.jsonl.archived',
          originalPath: '/s/a.jsonl',
          title: 'Archived thread',
          workspaceName: 'alpha',
          archivedAt: Date.now(),
        },
      ],
      loadArchivedSessions,
    })
    const popover = await openViewMenu(container)
    const item = [...popover.querySelectorAll('.view-menu-item')].find(
      (el) => el.textContent === 'Archived sessions'
    )
    if (!item) throw new Error('archived item not rendered')
    fireEvent.click(item)
    flush()
    expect(loadArchivedSessions).toHaveBeenCalled()
    expect(container.querySelector('.sidebar-archived')).not.toBeNull()
    expect(container.textContent).toContain('alpha')
    expect(container.querySelector('.sidebar-list:not(.sidebar-archived)')).toBeNull()

    // Back returns to the session list.
    const back = container.querySelector('button[aria-label="Back to sessions"]')
    if (!back) throw new Error('back button not rendered')
    fireEvent.click(back)
    flush()
    expect(container.querySelector('.sidebar-archived')).toBeNull()
  })

  it('Search from archived mode switches back to sessions and shows the field', async () => {
    const { container } = renderSidebar({})
    const popover = await openViewMenu(container)
    const item = [...popover.querySelectorAll('.view-menu-item')].find(
      (el) => el.textContent === 'Archived sessions'
    )
    if (!item) throw new Error('archived item not rendered')
    fireEvent.click(item)
    flush()
    expect(container.querySelector('.sidebar-archived')).not.toBeNull()

    const search = container.querySelector('button[aria-label="Toggle session search"]')
    if (!search) throw new Error('search button not rendered')
    fireEvent.click(search)
    flush()

    expect(container.querySelector('.sidebar-archived')).toBeNull()
    expect(container.querySelector('.sidebar-search-input')).not.toBeNull()
  })
})
