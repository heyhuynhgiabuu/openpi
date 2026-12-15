import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRIMARY_TABS_PREF,
  usePrimaryTabs,
  type UsePrimaryTabsDeps,
} from '../src/hooks/usePrimaryTabs'
import { parsePersistedTabEntries } from '../src/lib/primaryTabsPref'
import type { ActivityEntry, SessionListItem } from '../src/lib/ipc'

const prefs = new Map<string, string>()
const getPref = vi.fn(async (key: string) => prefs.get(key) ?? null)
const setPref = vi.fn(async (key: string, value: string) => {
  prefs.set(key, value)
})

async function flushAsync() {
  flush()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  flush()
}

function makeSession(path: string, title: string, workspacePath = '/ws/a'): SessionListItem {
  return {
    path,
    id: path,
    cwd: workspacePath,
    workspacePath,
    workspaceName: workspacePath.split('/').pop() ?? 'ws',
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

function makeActivity(sessionPath: string, status: ActivityEntry['status'], id = 1): ActivityEntry {
  return { sessionPath, conversationId: id, title: sessionPath, status, since: 1 }
}

function setup(
  overrides: {
    sessions?: SessionListItem[]
    sessionsLoaded?: boolean
    loadedWorkspacePath?: string | null
    selectedWorkspacePath?: string | null
    activity?: ActivityEntry[]
    activeSessionPath?: string | null
    homescreenOpen?: boolean
  } = {}
) {
  const [sessions, setSessions] = createSignal<SessionListItem[]>(overrides.sessions ?? [])
  const [sessionsLoaded, setSessionsLoaded] = createSignal(overrides.sessionsLoaded ?? true)
  const [selectedWorkspacePath, setSelectedWorkspacePath] = createSignal<string | null>(
    overrides.selectedWorkspacePath ?? '/ws/a'
  )
  const [loadedWorkspacePath, setLoadedWorkspacePath] = createSignal<string | null>(
    overrides.loadedWorkspacePath ?? overrides.selectedWorkspacePath ?? '/ws/a'
  )
  const [activity, setActivity] = createSignal<ActivityEntry[]>(overrides.activity ?? [])
  const [activeSessionPath, setActiveSessionPath] = createSignal<string | null>(
    overrides.activeSessionPath ?? 'durable://1'
  )
  const [homescreenOpen, setHomescreenOpen] = createSignal(overrides.homescreenOpen ?? false)

  const onOpenHome = vi.fn(() => setHomescreenOpen(true))
  const onReturnToActiveSession = vi.fn(() => setHomescreenOpen(false))
  const onOpenSession = vi.fn((path: string) => {
    setHomescreenOpen(false)
    setActiveSessionPath(path)
  })
  const onCreateSession = vi.fn(() => {
    setHomescreenOpen(false)
  })
  const onFocusComposer = vi.fn()

  let dispose: (() => void) | undefined
  const deps: UsePrimaryTabsDeps = {
    sessions,
    sessionsLoaded,
    loadedWorkspacePath,
    selectedWorkspacePath,
    activity,
    activeSessionPath,
    activeSessionTitle: () => 'Active title',
    homescreenOpen,
    onOpenHome,
    onReturnToActiveSession,
    onOpenSession,
    onCreateSession,
    onFocusComposer,
  }
  const tabs = createRoot((d) => {
    dispose = d
    return usePrimaryTabs(deps)
  })

  return {
    tabs,
    setSessions,
    setSessionsLoaded,
    setLoadedWorkspacePath,
    setSelectedWorkspacePath,
    setActivity,
    setActiveSessionPath,
    homescreenOpen,
    setHomescreenOpen,
    onOpenHome,
    onReturnToActiveSession,
    onOpenSession,
    onCreateSession,
    onFocusComposer,
    dispose: () => dispose?.(),
  }
}

beforeEach(() => {
  prefs.clear()
  getPref.mockClear()
  setPref.mockClear()
  Object.assign(window, { openpi: { getPref, setPref } })
})

afterEach(() => vi.unstubAllGlobals())

describe('usePrimaryTabs', () => {
  it('enforces exactly one active primary surface and never marks a session active on Home', async () => {
    const ctx = setup({
      sessions: [makeSession('durable://1', 'Alpha'), makeSession('durable://2', 'Beta')],
      activeSessionPath: 'durable://1',
    })
    await flushAsync()

    expect(ctx.tabs.activeSurface()).toEqual({ type: 'session', path: 'durable://1' })

    ctx.tabs.selectHome()
    flush()
    expect(ctx.homescreenOpen()).toBe(true)
    expect(ctx.tabs.activeSurface()).toEqual({ type: 'home' })

    // Returning to already-active session exits Home without reloading and focuses composer.
    ctx.tabs.openOrActivateSession('durable://1')
    flush()
    expect(ctx.onReturnToActiveSession).toHaveBeenCalledTimes(1)
    expect(ctx.onOpenSession).not.toHaveBeenCalled()
    expect(ctx.onFocusComposer).toHaveBeenCalledTimes(1)
    expect(ctx.tabs.activeSurface()).toEqual({ type: 'session', path: 'durable://1' })
    ctx.dispose()
  })

  it('selects right neighbor, then left neighbor, then Home on close, and reopens closed tabs', async () => {
    const ctx = setup({
      sessions: [
        makeSession('durable://1', 'One'),
        makeSession('durable://2', 'Two'),
        makeSession('durable://3', 'Three'),
      ],
      activeSessionPath: 'durable://1',
    })
    await flushAsync()

    ctx.tabs.openOrActivateSession('durable://2')
    ctx.tabs.openOrActivateSession('durable://3')
    flush()
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://1', 'durable://2', 'durable://3'])

    // Closing an inactive tab leaves active tab unchanged.
    ctx.tabs.openOrActivateSession('durable://2')
    flush()
    ctx.tabs.closeSessionTab('durable://1')
    flush()
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://2', 'durable://3'])
    expect(ctx.tabs.activeSurface()).toEqual({ type: 'session', path: 'durable://2' })

    // Closing active tab selects right neighbor (durable://3).
    ctx.tabs.closeSessionTab('durable://2')
    flush()
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://3'])
    expect(ctx.tabs.activeSurface()).toEqual({ type: 'session', path: 'durable://3' })

    // Reopen durable://1, then close active rightmost tab -> selects left neighbor.
    ctx.tabs.openOrActivateSession('durable://1')
    flush()
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://3', 'durable://1'])
    ctx.tabs.closeSessionTab('durable://1')
    flush()
    expect(ctx.tabs.activeSurface()).toEqual({ type: 'session', path: 'durable://3' })

    // Closing last session tab activates Home and does not re-add it.
    ctx.tabs.closeSessionTab('durable://3')
    flush()
    expect(ctx.tabs.openSessionPaths()).toEqual([])
    expect(ctx.homescreenOpen()).toBe(true)
    expect(ctx.tabs.activeSurface()).toEqual({ type: 'home' })

    // Reopening the still-loaded session recreates its tab and returns without reload.
    ctx.onReturnToActiveSession.mockClear()
    ctx.onOpenSession.mockClear()
    ctx.tabs.openOrActivateSession('durable://3')
    flush()
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://3'])
    expect(ctx.onReturnToActiveSession).toHaveBeenCalledTimes(1)
    expect(ctx.onOpenSession).not.toHaveBeenCalled()
    ctx.dispose()
  })

  it('persists order across remounts, survives corrupt prefs, and prunes stale sessions after load', async () => {
    prefs.set(
      PRIMARY_TABS_PREF,
      JSON.stringify(['durable://stale', 'durable://2', 'durable://1', 'durable://2'])
    )
    const ctx = setup({
      sessions: [],
      sessionsLoaded: false,
      activeSessionPath: 'durable://1',
    })
    await flushAsync()

    // Before sessionsLoaded becomes true, persisted tabs are preserved (not wiped).
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://stale', 'durable://2', 'durable://1'])

    // Once sessions load, stale path is pruned while valid tab order is preserved.
    ctx.setSessions([makeSession('durable://1', 'One'), makeSession('durable://2', 'Two')])
    ctx.setSessionsLoaded(true)
    await flushAsync()
    expect(ctx.tabs.openSessionPaths()).toEqual(['durable://2', 'durable://1'])
    const saved = parsePersistedTabEntries(prefs.get(PRIMARY_TABS_PREF) ?? null)
    expect(saved?.map((entry) => entry.path)).toEqual(['durable://2', 'durable://1'])
    ctx.dispose()

    // Multi-workspace persisted tabs survive restart, workspace switches before index reload,
    // and >30-day active session survives clicking Home.
    prefs.set(
      PRIMARY_TABS_PREF,
      JSON.stringify([
        { path: 'durable://other-ws', workspacePath: '/ws/b', title: 'Other Project' },
        { path: 'durable://stale-local', workspacePath: '/ws/a', title: 'Deleted' },
        { path: 'durable://old-active', workspacePath: '/ws/a', title: 'Old Active' },
      ])
    )
    const multi = setup({
      sessions: [makeSession('durable://1', 'One', '/ws/a')],
      sessionsLoaded: true,
      selectedWorkspacePath: '/ws/a',
      activeSessionPath: 'durable://old-active',
    })
    await flushAsync()
    expect(multi.tabs.openSessionPaths()).toEqual(['durable://other-ws', 'durable://old-active'])
    multi.tabs.selectHome()
    // Switching selectedWorkspacePath to /ws/b before /ws/b sessions load must not prune /ws/b tabs.
    multi.setSelectedWorkspacePath('/ws/b')
    await flushAsync()
    expect(multi.tabs.openSessionPaths()).toEqual(['durable://other-ws', 'durable://old-active'])
    multi.dispose()

    // Corrupt preference falls back cleanly without crashing.
    prefs.set(PRIMARY_TABS_PREF, '{bad-json')
    const recovered = setup({
      sessions: [makeSession('durable://1', 'One')],
      activeSessionPath: 'durable://1',
    })
    await flushAsync()
    expect(recovered.tabs.openSessionPaths()).toEqual(['durable://1'])
    recovered.dispose()
  })

  it('maps activity statuses from the shared activity read model keyed by session path', async () => {
    const ctx = setup({
      sessions: [makeSession('durable://1', 'Alpha'), makeSession('durable://2', 'Beta')],
      activity: [
        makeActivity('durable://1', 'running', 1),
        makeActivity('durable://2', 'error', 2),
      ],
      activeSessionPath: 'durable://1',
    })
    await flushAsync()
    ctx.tabs.openOrActivateSession('durable://2')
    flush()

    expect(ctx.tabs.sessionTabs().map((t) => [t.path, t.status])).toEqual([
      ['durable://1', 'running'],
      ['durable://2', 'error'],
    ])
    ctx.dispose()
  })
})
