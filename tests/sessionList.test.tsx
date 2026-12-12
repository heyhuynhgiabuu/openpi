import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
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
    updatedAt: new Date().toISOString(),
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
    activeSessionPath: null,
    pinnedSessions: new Set<string>(),
    onSelectSession: vi.fn(),
    onNewSession: vi.fn(),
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
    expect(headings[0]).toContain('Pinned (1)')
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
    const { container } = renderList()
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
    const { container } = renderList()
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

  it('row menu exposes pin, rename, archive and delete actions', () => {
    const onPin = vi.fn()
    const onDelete = vi.fn()
    const { container } = render(() => (
      <SessionRow
        session={session()}
        active={false}
        pinned={false}
        focused={false}
        onSelect={() => undefined}
        onFocus={() => undefined}
        onKeyDown={() => undefined}
        onPin={onPin}
        onArchive={() => undefined}
        onRename={() => undefined}
        onDelete={onDelete}
      />
    ))
    const trigger = container.querySelector('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    fireEvent.click(trigger)
    flush()
    const items = [...container.querySelectorAll('.sidebar-row-menu-item')].map((el) =>
      el.textContent?.trim()
    )
    expect(items).toEqual(['Pin', 'Rename', 'Archive', 'Delete'])
    const menuItem = (index: number) => {
      const el = container.querySelectorAll('.sidebar-row-menu-item')[index]
      if (!el) throw new Error(`menu item ${index} not rendered`)
      return el
    }
    fireEvent.click(menuItem(0))
    flush()
    expect(onPin).toHaveBeenCalledTimes(1)
    fireEvent.click(trigger)
    flush()
    fireEvent.click(menuItem(3))
    flush()
    expect(onDelete).toHaveBeenCalledTimes(1)
  })
})

describe('SessionRowMenu a11y', () => {
  function renderMenuRow() {
    return render(() => (
      <SessionRow
        session={session()}
        active={false}
        pinned={false}
        focused={false}
        onSelect={() => undefined}
        onFocus={() => undefined}
        onKeyDown={() => undefined}
        onPin={() => undefined}
        onArchive={() => undefined}
        onRename={() => undefined}
        onDelete={() => undefined}
      />
    ))
  }

  it('opening the menu focuses the first item; arrows cycle; Escape refocuses the trigger', async () => {
    const { container } = renderMenuRow()
    const trigger = container.querySelector<HTMLButtonElement>('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    expect(trigger.getAttribute('tabindex')).toBe('-1')

    fireEvent.click(trigger)
    flush()
    await Promise.resolve()
    const items = container.querySelectorAll<HTMLButtonElement>('.sidebar-row-menu-item')
    expect(document.activeElement).toBe(items[0])

    const menu = container.querySelector('.sidebar-row-menu')
    if (!menu) throw new Error('menu not rendered')
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    const second = items[1]
    if (!second) throw new Error('menu item 1 not rendered')
    fireEvent.keyDown(second, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[0])

    fireEvent.keyDown(document, { key: 'Escape' })
    flush()
    expect(container.querySelector('.sidebar-row-menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
