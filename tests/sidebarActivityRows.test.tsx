import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { SessionList } from '../src/components/sidebar/SessionList'
import type { ActivityEntry, ActivityStatus, SessionListItem } from '../src/lib/ipc'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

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

let activitySeq = 0
function activity(
  sessionPath: string,
  status: ActivityStatus,
  since = 0,
  extra: Partial<ActivityEntry> = {}
): ActivityEntry {
  activitySeq += 1
  return { sessionPath, conversationId: activitySeq, title: sessionPath, status, since, ...extra }
}

function listProps(overrides: Partial<Parameters<typeof SessionList>[0]> = {}) {
  return {
    sessions: [],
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
}

describe('sidebar synthesized activity rows', () => {
  it('clears a synthesized ghost row when its removal push arrives as idle', () => {
    const foreign = activity('durable://9', 'error', Date.now(), { title: 'foreign thread' })
    const [entries, setEntries] = createSignal<ActivityEntry[]>([foreign])
    const props = listProps({ sessions: [session({ path: 'durable://1', title: 'local thread' })] })
    const { container } = render(() => <SessionList {...props} activity={entries()} />)
    expect(container.textContent).toContain('foreign thread')

    setEntries([{ ...foreign, status: 'idle' }])
    flush()

    expect(container.textContent).not.toContain('foreign thread')
    expect(container.querySelector('[aria-label="Needs attention"]')).toBeNull()
    expect(container.textContent).toContain('local thread')
  })

  it('keeps an unchanged row DOM node and focus when unrelated activity arrives', () => {
    const stable = session({ path: '/stable.jsonl', title: 'stable thread' })
    const [entries, setEntries] = createSignal<ActivityEntry[]>([])
    const props = listProps({ sessions: [stable] })
    const { container } = render(() => <SessionList {...props} activity={entries()} />)
    const row = container.querySelector<HTMLButtonElement>('.sidebar-session-open')
    if (!row) throw new Error('stable row not rendered')
    row.focus()
    expect(document.activeElement).toBe(row)

    setEntries([activity('durable://55', 'running', Date.now())])
    flush()

    expect(container.querySelector<HTMLButtonElement>('.sidebar-session-open')).toBe(row)
    expect(document.activeElement).toBe(row)

    const trigger = container.querySelector<HTMLButtonElement>('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    fireEvent.click(trigger)
    flush()
    const menu = document.querySelector('.sidebar-row-menu')
    expect(menu).toBeTruthy()
    setEntries([activity('durable://56', 'compacting', Date.now())])
    flush()
    expect(document.querySelector('.sidebar-row-menu')).toBe(menu)
  })

  it('forwards the synthesized row metadata to archive and delete handlers', () => {
    const remotePath = formatRemoteWorkspaceKey('opaque-target-id', '/srv/app')
    const onArchiveSession = vi.fn()
    const onDeleteSession = vi.fn()
    const props = listProps({
      workspaces: [
        { path: remotePath, displayName: 'prod-box:app', lastOpenedAt: null, sessionCount: 1 },
      ],
      onArchiveSession,
      onDeleteSession,
    })
    const foreign = activity('durable://9', 'error', Date.now(), {
      title: 'remote thread',
      workspacePath: remotePath,
    })
    const { container } = render(() => <SessionList {...props} activity={[foreign]} />)
    const trigger = container.querySelector<HTMLButtonElement>('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    const menuItem = (index: number) => {
      const menus = document.querySelectorAll('.sidebar-row-menu')
      const item = menus[menus.length - 1]?.querySelectorAll('button')[index]
      if (!item) throw new Error(`menu item ${index} not rendered`)
      return item
    }
    const expectedRow = expect.objectContaining({
      path: 'durable://9',
      title: 'remote thread',
      workspaceName: 'prod-box:app',
      workspacePath: remotePath,
    })

    fireEvent.click(trigger)
    flush()
    fireEvent.click(menuItem(2))
    flush()
    expect(onArchiveSession).toHaveBeenCalledWith(expectedRow)

    fireEvent.click(trigger)
    flush()
    fireEvent.click(menuItem(3))
    flush()
    expect(onDeleteSession).toHaveBeenCalledWith(expectedRow)
  })
})
