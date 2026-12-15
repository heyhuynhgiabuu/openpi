import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { SessionList } from '../src/components/sidebar/SessionList'
import { SessionRow } from '../src/components/sidebar/SessionRow'
import type { SessionListItem } from '../src/lib/ipc'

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
    updatedAt: new Date(Date.now() - seq * 1_000).toISOString(),
    messageCount: 1,
    firstMessage: '',
    parentSessionPath: null,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0.42,
    entryCount: 1,
    branchCount: 0,
    lastModel: '',
    active: false,
    ...partial,
  }
}

function renderList(overrides: Partial<Parameters<typeof SessionList>[0]> = {}) {
  const props = {
    sessions: [session({ title: 'first thread' }), session({ title: 'second thread' })],
    activity: [],
    workspaces: [],
    activeSessionPath: null,
    pinnedSessions: new Set<string>(),
    groupBy: 'workspace' as const,
    sortBy: 'updated' as const,
    onMarkAllDone: vi.fn(),
    onSelectSession: vi.fn(),
    onPinSession: vi.fn(),
    onArchiveSession: vi.fn(),
    onRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    ...overrides,
  }
  return { props, ...render(() => <SessionList {...props} />) }
}

describe('SessionList', () => {
  it('renders session rows with title, relative time and a cost badge', () => {
    const { container } = renderList()
    const titles = [...container.querySelectorAll('.sidebar-session-title')].map(
      (el) => el.textContent
    )
    expect(titles).toContain('first thread')
    const cost = container.querySelector('.sidebar-session-cost')
    expect(cost?.textContent).toBe('$0.4200')
    expect(cost?.getAttribute('title')).toBe('150 tokens')
  })

  it('groups by workspace and moves pinned rows to the Pinned section', () => {
    const pinned = session({ path: '/p.jsonl', title: 'keep me' })
    const { container } = renderList({
      sessions: [pinned, session({ title: 'other' })],
      pinnedSessions: new Set(['/p.jsonl']),
    })
    const headings = [...container.querySelectorAll('.sidebar-section-heading')].map((el) =>
      el.textContent?.trim()
    )
    expect(headings[0]).toContain('Pinned')
    expect(
      container.querySelector('.sidebar-section-heading .sidebar-section-count')?.textContent
    ).toBe('1')
    const pinnedSection = container.querySelectorAll('.sidebar-section')[0]
    expect(pinnedSection?.textContent).toContain('keep me')
  })

  it('arrow keys move focus between rows and Enter selects the session', () => {
    const { container, props } = renderList()
    const rows = container.querySelectorAll<HTMLButtonElement>('.sidebar-session-open')
    const row = (index: number) => {
      const el = rows[index]
      if (!el) throw new Error(`row ${index} not rendered`)
      return el
    }
    fireEvent.keyDown(row(0), { key: 'ArrowDown' })
    flush()
    expect(document.activeElement).toBe(row(1))
    fireEvent.keyDown(row(1), { key: 'Enter' })
    flush()
    expect(props.onSelectSession).toHaveBeenCalledWith(props.sessions[1]?.path)
    fireEvent.keyDown(row(1), { key: 'Home' })
    flush()
    expect(document.activeElement).toBe(row(0))
  })

  it('filters rows via the search input', () => {
    const { container } = renderList({ searchOpen: true })
    const input = container.querySelector<HTMLInputElement>('.sidebar-search-input')
    if (!input) throw new Error('search input not rendered')
    fireEvent.input(input, { target: { value: 'second' } })
    flush()
    const titles = [...container.querySelectorAll('.sidebar-session-title')].map(
      (el) => el.textContent
    )
    expect(titles).toEqual(['second thread'])
  })
})

describe('SessionList — roving focus across re-renders', () => {
  it('after filtering and clearing, exactly one row is tabbable and arrows work', () => {
    const { container } = renderList({ searchOpen: true })
    const input = container.querySelector<HTMLInputElement>('.sidebar-search-input')
    if (!input) throw new Error('search input not rendered')
    fireEvent.input(input, { target: { value: 'first' } })
    flush()
    fireEvent.input(input, { target: { value: '' } })
    flush()
    const rows = container.querySelectorAll<HTMLButtonElement>('.sidebar-session-open')
    const tabbable = [...rows].filter((el) => el.getAttribute('tabindex') === '0')
    expect(tabbable).toHaveLength(1)
    const row = (index: number) => {
      const el = rows[index]
      if (!el) throw new Error(`row ${index} not rendered`)
      return el
    }
    fireEvent.keyDown(row(0), { key: 'ArrowDown' })
    flush()
    expect(document.activeElement).toBe(row(1))
  })
})

describe('SessionRow', () => {
  it('marks the active session and shows an SSH chip for remote workspaces', () => {
    const remote = session({
      workspacePath: 'ssh://host/ws',
      workspaceName: 'host',
    })
    const { container } = render(() => (
      <SessionRow
        session={remote}
        active={true}
        pinned={false}
        focused={true}
        onSelect={() => undefined}
        onFocus={() => undefined}
        onKeyDown={() => undefined}
        onPin={() => undefined}
        onArchive={() => undefined}
        onRename={() => undefined}
        onDelete={() => undefined}
      />
    ))
    expect(container.querySelector('.sidebar-session')?.classList.contains('is-active')).toBe(true)
    expect(container.querySelector('.sidebar-session-ssh')?.textContent).toBe('SSH')
  })

  it('labels workspace groups only when there is more than one', () => {
    const single = renderList()
    expect(single.container.querySelectorAll('.sidebar-group-label')).toHaveLength(0)
    single.unmount()

    const { container } = renderList({
      sessions: [
        session({ title: 'a', cwd: '/ws/a', workspacePath: '/ws/a', workspaceName: 'alpha' }),
        session({ title: 'b', cwd: '/ws/b', workspacePath: '/ws/b', workspaceName: 'beta' }),
      ],
    })
    const labels = [...container.querySelectorAll('.sidebar-group-label')].map(
      (el) => el.textContent
    )
    expect(labels).toHaveLength(2)
  })

  it('hides the search field until opened and closes it on Escape, clearing the filter', () => {
    const closed = renderList()
    expect(closed.container.querySelector('.sidebar-search-input')).toBeNull()
    closed.unmount()

    const onCloseSearch = vi.fn()
    const { container } = renderList({ searchOpen: true, onCloseSearch })
    const input = container.querySelector<HTMLInputElement>('.sidebar-search-input')
    if (!input) throw new Error('search input not rendered')
    fireEvent.input(input, { target: { value: 'second' } })
    flush()
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(1)
    fireEvent.keyDown(input, { key: 'Escape' })
    flush()
    expect(onCloseSearch).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(2)
  })

  it('keeps the heading when the only section is collapsed', () => {
    const { container } = renderList()
    const toggle = container.querySelector<HTMLButtonElement>('.sidebar-section-toggle')
    if (!toggle) throw new Error('section toggle missing')
    fireEvent.click(toggle)
    flush()
    expect(container.querySelector('.sidebar-empty')).toBeNull()
    expect(container.querySelector('.sidebar-section-toggle')?.textContent).toContain('Recent')
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(0)
    fireEvent.click(toggle)
    flush()
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(2)
  })

  it('collapses a section from its heading and drops its rows from arrow navigation', () => {
    const pinned = session({ path: '/p.jsonl', title: 'keep me' })
    const { container } = renderList({
      sessions: [pinned, session({ title: 'other' })],
      pinnedSessions: new Set(['/p.jsonl']),
    })
    const toggle = container.querySelector<HTMLButtonElement>('.sidebar-section-toggle')
    if (!toggle) throw new Error('section toggle missing')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    flush()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const titles = [...container.querySelectorAll('.sidebar-session-title')].map(
      (el) => el.textContent
    )
    expect(titles).toEqual(['other'])
    const tabbable = [...container.querySelectorAll('.sidebar-session-open')].filter(
      (el) => el.getAttribute('tabindex') === '0'
    )
    expect(tabbable).toHaveLength(1)
  })
})

describe('SessionList — search lifecycle', () => {
  it('closes search when the list unmounts (sidebar collapse)', async () => {
    const onCloseSearch = vi.fn()
    const { unmount } = renderList({ searchOpen: true, onCloseSearch })
    unmount()
    await Promise.resolve()
    expect(onCloseSearch).toHaveBeenCalled()
  })

  it('shows matches inside a collapsed section while searching', () => {
    const { container } = renderList({ searchOpen: true })
    const toggle = container.querySelector<HTMLButtonElement>('.sidebar-section-toggle')
    if (!toggle) throw new Error('section toggle missing')
    fireEvent.click(toggle)
    flush()
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(0)
    const input = container.querySelector<HTMLInputElement>('.sidebar-search-input')
    if (!input) throw new Error('search input not rendered')
    fireEvent.input(input, { target: { value: 'second' } })
    flush()
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(1)
  })

  it('drops the filter when search is closed from outside the field', () => {
    const [open, setOpen] = createSignal(true)
    const props = {
      sessions: [session({ title: 'first thread' }), session({ title: 'second thread' })],
      activity: [],
      workspaces: [],
      activeSessionPath: null,
      pinnedSessions: new Set<string>(),
      onSelectSession: vi.fn(),
      onPinSession: vi.fn(),
      onArchiveSession: vi.fn(),
      onRenameSession: vi.fn(),
      onDeleteSession: vi.fn(),
      groupBy: 'workspace' as const,
      sortBy: 'updated' as const,
      onMarkAllDone: vi.fn(),
    }
    const { container } = render(() => <SessionList {...props} searchOpen={open()} />)
    const input = container.querySelector<HTMLInputElement>('.sidebar-search-input')
    if (!input) throw new Error('search input not rendered')
    fireEvent.input(input, { target: { value: 'second' } })
    flush()
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(1)
    setOpen(false)
    flush()
    expect(container.querySelectorAll('.sidebar-session')).toHaveLength(2)
  })
})
