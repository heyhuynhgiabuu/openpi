/**
 * Derived TopBar state extracted from App.tsx to keep it under the
 * 300-LOC file budget (AGENTS.md).
 */
import { createMemo, createRoot, createTrackedEffect, onSettled } from 'solid-js'
import type { AppSessionMemos } from './appSessionMemos'
import type { useAppArchive } from '../hooks/useAppArchive'
import type { useAppFileManager } from '../hooks/useAppFileManager'
import type { useOpenPiSession } from '../hooks/useOpenPiSession'
import { usePrimaryTabs } from '../hooks/usePrimaryTabs'
import { runtimeCapabilities } from '../lib/daemon/runtimeCapabilities'
import type { ActivityEntry } from '../lib/ipc'
import {
  buildKeybindingEntries,
  eventMatchesBinding,
  type KeybindingOverrides,
} from '../lib/keybindings'
import { OPEN_DIALOG_SELECTOR, overlaysOpen } from '../lib/overlayState'
import { isMacPlatform } from '../lib/shortcutFormat'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'

export function createTopBarDerived(deps: {
  session: ReturnType<typeof useOpenPiSession>
  memos: AppSessionMemos
  archive: ReturnType<typeof useAppArchive>
  fileManager: ReturnType<typeof useAppFileManager>
  gitSyncLabel: () => string
  /** Reads the TopBar's registered rename starter; invoked once active. */
  triggerRename?: () => (() => void) | undefined
  homescreenOpen?: () => boolean
  onOpenHome?: () => void
  onExitHomescreen?: () => void
  activity?: () => ActivityEntry[]
  customKeybindings?: () => KeybindingOverrides
}) {
  const { session, memos, archive, fileManager } = deps

  const exitHomescreen = () => {
    if (deps.homescreenOpen?.()) deps.onExitHomescreen?.()
  }

  const restoreActiveWorkspace = () => {
    const activeWorkspace = session.ready?.rootCwd ?? session.ready?.cwd
    if (activeWorkspace && session.selectedWorkspacePath !== activeWorkspace) {
      void session.selectWorkspace(activeWorkspace).catch(() => undefined)
    }
  }

  const returnToActiveSession = () => {
    exitHomescreen()
    restoreActiveWorkspace()
  }

  const visibleModels = () =>
    session.models.filter((m) => !fileManager.hiddenModels().has(`${m.provider}/${m.id}`))

  const gitUpstream = createMemo(() => deps.gitSyncLabel() || null)
  const onNewWorktreeSession = createMemo(() => {
    const target = session.newSessionTarget()
    return target && !isRemoteWorkspaceKey(target) && runtimeCapabilities().canCreateWorktree
      ? () => {
          exitHomescreen()
          void session.createNewSession('worktree').catch(() => undefined)
        }
      : undefined
  })
  const onNewGondolinSession = createMemo(() => {
    const target = session.newSessionTarget()
    if (!target || isRemoteWorkspaceKey(target) || !window.openpi?.gondolin) return undefined
    const mode = runtimeCapabilities().canCreateWorktree ? 'worktree' : 'local'
    return () => {
      exitHomescreen()
      void session.createNewSession(mode, undefined, 'gondolin').catch(() => undefined)
    }
  })
  const selectSession = (path: string) => {
    if (path === memos.activeSessionPath()) {
      returnToActiveSession()
      return
    }
    exitHomescreen()
    void session.openExistingSession({ path })
  }
  const createNewSession = () => {
    exitHomescreen()
    void session.createNewSession().catch(() => undefined)
  }
  const isPinnedSession = createMemo(() => {
    const p = memos.activeSessionPath()
    return p ? archive.pinnedSessions().has(p) : false
  })
  const togglePinActive = () => {
    const p = memos.activeSessionPath()
    if (p) archive.togglePinSession(p)
  }
  const archiveActive = () => {
    const p = memos.activeSessionPath()
    if (p) void archive.handleArchiveSession(p)
  }
  const canForkSession = createMemo(
    () =>
      Boolean(memos.activeSessionPath()) &&
      !memos.conversationStreaming() &&
      memos.conversationMessages().length > 0 &&
      !session.isSubSession()
  )
  const forkActive = () => {
    if (!canForkSession()) return
    void session.forkFromMessage()
  }

  // Rename edits the TopBar's name field for the ACTIVE session, so the
  // starter waits until the opened session is active — otherwise the input
  // would prefill the previous session's title. The wait is cancellable: a
  // newer openAndRename or a navigation to another session abandons it, and a
  // timeout bounds it if the session never activates.
  let renameGeneration = 0
  let pendingRenameCancel: (() => void) | undefined

  const waitForActivation = (path: string) =>
    new Promise<boolean>((resolve) => {
      const pathAtStart = memos.activeSessionPath()
      let done = false
      let dispose: (() => void) | undefined
      const finish = (activated: boolean) => {
        if (done) return
        done = true
        clearTimeout(timer)
        // Dispose on a microtask — the root may still be mid-construction.
        queueMicrotask(() => dispose?.())
        resolve(activated)
      }
      const timer = setTimeout(() => finish(false), 5000)
      dispose = createRoot((rootDispose) => {
        createTrackedEffect(() => {
          const active = memos.activeSessionPath()
          if (active === path) finish(true)
          else if (active && active !== pathAtStart) finish(false)
        })
        return rootDispose
      })
      pendingRenameCancel = () => finish(false)
    })

  const primaryTabs = usePrimaryTabs({
    sessions: () => session.sessions ?? [],
    sessionsLoaded: () => session.sessionsLoaded ?? false,
    loadedWorkspacePath: () => session.loadedWorkspacePath ?? null,
    selectedWorkspacePath: () => session.selectedWorkspacePath ?? null,
    activity: () => deps.activity?.() ?? [],
    activeSessionPath: memos.activeSessionPath,
    activeSessionTitle: () => memos.displayName?.() ?? '',
    activeWorktreeBranch: () => memos.worktreeBranch?.() ?? null,
    homescreenOpen: () => deps.homescreenOpen?.() ?? false,
    onOpenHome: () => deps.onOpenHome?.(),
    onReturnToActiveSession: returnToActiveSession,
    onOpenSession: selectSession,
    onCreateSession: createNewSession,
    onFocusComposer: () => session.focusComposer?.(),
  })

  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || event.defaultPrevented) return
      if (overlaysOpen() || Boolean(document.querySelector(OPEN_DIALOG_SELECTOR))) return
      const modMatch = isMacPlatform()
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey
      if (!modMatch || event.altKey || event.shiftKey) return
      const match = /^Digit([1-9])$/.exec(event.code)
      if (!match) return
      if (deps.customKeybindings) {
        const activeBindings = buildKeybindingEntries(deps.customKeybindings())
        if (activeBindings.some((entry) => eventMatchesBinding(event, entry.keys))) return
      }
      const digit = Number(match[1])
      const tabs = primaryTabs.sessionTabs()
      const target = digit === 9 && tabs.length > 9 ? tabs[tabs.length - 1] : tabs[digit - 1]
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      primaryTabs.openOrActivateSession(target.path)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  })

  const openAndRename = (path: string) => {
    primaryTabs.ensureSessionTab(path)
    exitHomescreen()
    renameGeneration += 1
    const generation = renameGeneration
    pendingRenameCancel?.()
    const waiting = waitForActivation(path)
    return void session
      .openExistingSession({ path })
      .then(() => waiting)
      .then((activated) => {
        if (activated && generation === renameGeneration && memos.activeSessionPath() === path)
          deps.triggerRename?.()?.()
      })
      .catch(() => undefined)
  }

  return {
    openAndRename,
    selectSession,
    returnToActiveSession,
    createNewSession,
    primaryTabs,
    visibleModels,
    gitUpstream,
    onNewWorktreeSession,
    onNewGondolinSession,
    isPinnedSession,
    togglePinActive,
    archiveActive,
    canForkSession,
    forkActive,
  }
}
