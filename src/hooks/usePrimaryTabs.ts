/**
 * Primary surface tab state: pinned Home plus open session tabs.
 * Owns ordered open session paths, persistence via window.openpi prefs,
 * stale-session pruning, close-neighbor selection, and activity status lookup.
 */
import { createMemo, createSignal, createTrackedEffect, onSettled } from 'solid-js'
import type { ActivityEntry, ActivityStatus, SessionListItem } from '../lib/ipc'
import {
  type CachedSessionMeta,
  dedupePaths,
  parsePersistedTabEntries,
  PRIMARY_TABS_PREF,
  samePaths,
  serializePrimaryTabsPref,
} from '../lib/primaryTabsPref'
import { formatSessionTabTitle } from '../lib/sessionTitle'

export { PRIMARY_TABS_PREF }

export type PrimarySurface = { type: 'home' } | { type: 'session'; path: string }

export interface PrimarySessionTab {
  path: string
  title: string
  status: ActivityStatus
  worktreeBranch: string | null
}

export interface UsePrimaryTabsDeps {
  sessions: () => SessionListItem[]
  sessionsLoaded?: () => boolean
  loadedWorkspacePath?: () => string | null
  selectedWorkspacePath?: () => string | null
  activity: () => ActivityEntry[]
  activeSessionPath: () => string | null
  activeSessionTitle: () => string
  activeWorktreeBranch?: () => string | null
  homescreenOpen: () => boolean
  onOpenHome: () => void
  onReturnToActiveSession: () => void
  onOpenSession: (path: string) => void
  onCreateSession: () => void
  onFocusComposer?: () => void
}

export function usePrimaryTabs(deps: UsePrimaryTabsDeps) {
  const initialActive = deps.activeSessionPath()
  const [openSessionPaths, setOpenSessionPaths] = createSignal<string[]>(
    initialActive && !deps.homescreenOpen() ? [initialActive] : []
  )
  const [hydrated, setHydrated] = createSignal(false)
  const sessionCache = new Map<string, CachedSessionMeta>()
  let lastSyncedActivePath: string | null = initialActive
  let userMutatedBeforeHydrate = false

  const persistPaths = (paths: readonly string[]) => {
    const setPref = window.openpi?.setPref
    if (!setPref) return
    void setPref(
      PRIMARY_TABS_PREF,
      serializePrimaryTabsPref(paths, sessionCache, deps.activeSessionPath())
    ).catch(() => undefined)
  }

  const updatePaths = (updater: (prev: string[]) => string[], shouldPersist = true): string[] => {
    let resolved: string[] = []
    let changed = false
    setOpenSessionPaths((prev) => {
      resolved = dedupePaths(updater(prev))
      if (samePaths(prev, resolved)) return prev
      changed = true
      return resolved
    })
    if (changed && shouldPersist) persistPaths(resolved)
    return resolved
  }

  onSettled(() => {
    let disposed = false
    const getPref = window.openpi?.getPref
    if (!getPref) {
      setHydrated(true)
      return
    }
    void getPref(PRIMARY_TABS_PREF)
      .then((raw) => {
        if (disposed) return
        const entries = parsePersistedTabEntries(raw)
        if (!entries || userMutatedBeforeHydrate) return
        for (const entry of entries) {
          if (entry.workspacePath && !sessionCache.has(entry.path)) {
            sessionCache.set(entry.path, {
              title: entry.title ?? '',
              workspacePath: entry.workspacePath,
              worktreeBranch: null,
            })
          }
        }
        const persisted = entries.map((entry) => entry.path)
        const currentActive = deps.activeSessionPath()
        const merged =
          currentActive && !deps.homescreenOpen() && !persisted.includes(currentActive)
            ? [...persisted, currentActive]
            : persisted
        setOpenSessionPaths(merged)
      })
      .catch(() => undefined)
      .finally(() => {
        if (!disposed) setHydrated(true)
      })
    return () => {
      disposed = true
    }
  })

  // Keep lightweight metadata for seen sessions so switching projects on Home
  // preserves titles and avoids pruning valid tabs from other workspaces.
  // Re-persist when metadata for an already-open tab arrives or changes.
  createTrackedEffect(() => {
    const open = new Set(openSessionPaths())
    let openMetaChanged = false
    for (const item of deps.sessions()) {
      const prev = sessionCache.get(item.path)
      const next: CachedSessionMeta = {
        title: item.title,
        workspacePath: item.workspacePath,
        worktreeBranch: item.worktreeBranch ?? null,
      }
      sessionCache.set(item.path, next)
      if (
        open.has(item.path) &&
        (!prev || prev.workspacePath !== next.workspacePath || prev.title !== next.title)
      ) {
        openMetaChanged = true
      }
    }
    if (hydrated() && openMetaChanged) {
      persistPaths(openSessionPaths())
    }
  })

  // Only append when activeSessionPath transitions to a different session so
  // explicitly closing the last tab (leaving activeSessionPath loaded) does
  // not immediately re-add it.
  createTrackedEffect(() => {
    const activePath = deps.activeSessionPath()
    if (!activePath || activePath === lastSyncedActivePath) return
    lastSyncedActivePath = activePath
    userMutatedBeforeHydrate = true
    updatePaths((prev) => (prev.includes(activePath) ? prev : [...prev, activePath]))
  })

  // Prune stale/deleted/archived session tabs once the session list is loaded
  // for the currently selected workspace (never against a stale workspace list).
  createTrackedEffect(() => {
    if (!hydrated()) return
    const loaded = deps.sessionsLoaded ? deps.sessionsLoaded() : deps.sessions().length > 0
    if (!loaded) return

    const currentWorkspace = deps.selectedWorkspacePath?.() ?? null
    const loadedWorkspace = deps.loadedWorkspacePath ? deps.loadedWorkspacePath() : currentWorkspace
    if (currentWorkspace && loadedWorkspace !== currentWorkspace) return

    const knownPaths = new Set(deps.sessions().map((item) => item.path))
    const activePath = deps.activeSessionPath()
    const current = openSessionPaths()

    const kept = current.filter((path) => {
      if (knownPaths.has(path)) return true
      if (path === activePath) return true
      const cached = sessionCache.get(path)
      if (cached && currentWorkspace && cached.workspacePath !== currentWorkspace) return true
      return false
    })

    if (kept.length === current.length) return
    updatePaths(() => kept)
  })

  const activityByPath = createMemo(() => {
    const map = new Map<string, ActivityStatus>()
    for (const entry of deps.activity()) {
      if (!map.has(entry.sessionPath)) map.set(entry.sessionPath, entry.status)
    }
    return map
  })

  const sessionTabs = createMemo<PrimarySessionTab[]>(() => {
    const byPath = new Map(deps.sessions().map((item) => [item.path, item]))
    const activePath = deps.activeSessionPath()
    const activityMap = activityByPath()
    return openSessionPaths().map((path) => {
      const listed = byPath.get(path)
      const cached = sessionCache.get(path)
      const rawTitle =
        listed?.title || cached?.title || (path === activePath ? deps.activeSessionTitle() : '')
      const worktreeBranch =
        listed?.worktreeBranch ??
        cached?.worktreeBranch ??
        (path === activePath ? (deps.activeWorktreeBranch?.() ?? null) : null)
      return {
        path,
        title: formatSessionTabTitle(rawTitle),
        status: activityMap.get(path) ?? 'idle',
        worktreeBranch,
      }
    })
  })

  const activeSurface = createMemo<PrimarySurface>(() => {
    if (deps.homescreenOpen()) return { type: 'home' }
    const activePath = deps.activeSessionPath()
    if (activePath && openSessionPaths().includes(activePath)) {
      return { type: 'session', path: activePath }
    }
    return { type: 'home' }
  })

  const selectHome = () => {
    if (!deps.homescreenOpen()) deps.onOpenHome()
  }

  const ensureSessionTab = (path: string) => {
    userMutatedBeforeHydrate = true
    updatePaths((prev) => (prev.includes(path) ? prev : [...prev, path]))
  }

  const openOrActivateSession = (path: string) => {
    ensureSessionTab(path)
    if (path === deps.activeSessionPath()) {
      deps.onReturnToActiveSession()
      deps.onFocusComposer?.()
      return
    }
    deps.onOpenSession(path)
    deps.onFocusComposer?.()
  }

  const createSession = () => {
    deps.onCreateSession()
    deps.onFocusComposer?.()
  }

  const closeSessionTab = (path: string) => {
    const current = openSessionPaths()
    const idx = current.indexOf(path)
    if (idx === -1) return

    const surface = activeSurface()
    const wasActiveTab = surface.type === 'session' && surface.path === path
    const remaining = current.filter((item) => item !== path)

    userMutatedBeforeHydrate = true
    updatePaths(() => remaining)

    if (!wasActiveTab) return
    if (remaining.length === 0) {
      deps.onOpenHome()
      return
    }
    const nextPath = remaining[idx] ?? remaining[idx - 1]
    if (nextPath) openOrActivateSession(nextPath)
  }

  return {
    openSessionPaths,
    sessionTabs,
    activeSurface,
    selectHome,
    ensureSessionTab,
    openOrActivateSession,
    createSession,
    closeSessionTab,
  }
}
