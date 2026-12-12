/**
 * Derived TopBar state extracted from App.tsx to keep it under the
 * 300-LOC file budget (AGENTS.md).
 */
import { createMemo, until } from 'solid-js'
import type { AppSessionMemos } from './appSessionMemos'
import type { useAppArchive } from '../hooks/useAppArchive'
import type { useAppFileManager } from '../hooks/useAppFileManager'
import type { useOpenPiSession } from '../hooks/useOpenPiSession'
import { gitChangeCount as changeCountOf } from '../lib/gitStats'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'

export function createTopBarDerived(deps: {
  session: ReturnType<typeof useOpenPiSession>
  memos: AppSessionMemos
  archive: ReturnType<typeof useAppArchive>
  fileManager: ReturnType<typeof useAppFileManager>
  gitSyncLabel: () => string
  /** Reads the TopBar's registered rename starter; invoked once active. */
  triggerRename?: () => (() => void) | undefined
}) {
  const { session, memos, archive, fileManager } = deps

  const visibleModels = () =>
    session.models.filter((m) => !fileManager.hiddenModels().has(`${m.provider}/${m.id}`))

  const gitUpstream = createMemo(() => deps.gitSyncLabel() || null)
  const gitChangeCount = createMemo(() => changeCountOf(session.gitStats))
  const onNewWorktreeSession = createMemo(() =>
    !isRemoteWorkspaceKey(memos.cwd())
      ? () => void session.createNewSession('worktree').catch(() => undefined)
      : undefined
  )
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

  // Rename edits the TopBar's name field for the ACTIVE session, so the
  // starter waits until the opened session is active — otherwise the input
  // would prefill the previous session's title.
  const openAndRename = (path: string) =>
    void session
      .openExistingSession(
        // SAFETY: openExistingSession only reads `.path` from the item.
        { path } as Parameters<typeof session.openExistingSession>[0]
      )
      .then(() => until(() => (memos.activeSessionPath() === path ? true : null)))
      .then(() => deps.triggerRename?.()?.())
      .catch(() => undefined)

  return {
    openAndRename,
    visibleModels,
    gitUpstream,
    gitChangeCount,
    onNewWorktreeSession,
    isPinnedSession,
    togglePinActive,
    archiveActive,
  }
}
