import { type IpcMain, shell } from 'electron'
import type { ArchivedSessionItem, ArchiveSessionsResult, OutputLine } from '../../src/lib/ipc'
import {
  archiveSessionsRequestSchema,
  deleteSessionRequestSchema,
  deleteSessionsRequestSchema,
  IPC,
  unarchiveSessionsRequestSchema,
} from '../../src/lib/ipc'
import { listArchivedSessions } from './archivedList'
import {
  createLifecycleSerializer,
  removeActivityEntries,
  withActivityRestoreOnFailure,
} from './activityLifecycle'
import type { DurableMainHost } from './durableMainHost'
import { durableSessionPath, isDurableSessionPath, parseDurableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'
import { moveSessionFileNoReplace, resolveAuthorizedSessionFile } from './sessionPath'
import { cleanupSessionWorktree, resolveReplacementCwd } from './worktreeStore'

interface DurableDeleteOutcome {
  changed: number
  indexAvailable: boolean
}

interface SessionArchiveIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getSessionIndex?: () => SessionIndexStore | null
  getDurableMainHost?: () => DurableMainHost | null
  emitNotificationsChanged?: () => Promise<void> | void
  getActiveSessionFile: () => string | null
  getActiveCwd: () => string | null
  startSession: (cwd: string) => Promise<void>
  fallbackToDeferredWorkspace?: (cwd: string) => Promise<void>
  refreshSessionIndex: () => Promise<void>
  emitOutputLine: (line: OutputLine) => void
}

export function registerSessionArchiveIpc(deps: SessionArchiveIpcDeps): void {
  const serializeLifecycle = createLifecycleSerializer()
  const emitNotificationsChanged = (): void => {
    try {
      void Promise.resolve(deps.emitNotificationsChanged?.()).catch(() => undefined)
    } catch {
      // Renderer refresh is best-effort once lifecycle state is already committed.
    }
  }

  const notificationPathsFor = (
    submittedPaths: readonly string[],
    conversationIds: readonly number[]
  ): string[] => [
    ...new Set([...submittedPaths, ...conversationIds.map((id) => durableSessionPath(id))]),
  ]

  const replaceActiveDurableSession = async (
    index: SessionIndexStore | null | undefined,
    targetPathSet: ReadonlySet<string>
  ): Promise<void> => {
    const activeFile = deps.getActiveSessionFile()
    const activeCwd = deps.getActiveCwd()
    if (!activeFile || !targetPathSet.has(activeFile) || !activeCwd) return
    const nextCwd = await resolveReplacementCwd(index?.database, activeFile, activeCwd)
    try {
      await deps.startSession(nextCwd)
    } catch {
      // Only fall back when the archived/deleted session is still active (or cleared);
      // preserve any concurrent switch to another live session.
      const currentFile = deps.getActiveSessionFile()
      if (!currentFile || targetPathSet.has(currentFile)) {
        await deps.fallbackToDeferredWorkspace?.(nextCwd).catch(() => undefined)
      }
    }
  }

  const deleteDurableSessions = (durablePaths: readonly string[]): Promise<DurableDeleteOutcome> =>
    serializeLifecycle(async () => {
      const index = deps.getSessionIndex?.()
      const targetIds = index
        ? await index.listDurableDeletionTargets(durablePaths)
        : durablePaths
            .map((dp) => parseDurableSessionPath(dp))
            .filter((id): id is number => id !== null)
      const targetPathSet = new Set([
        ...durablePaths,
        ...targetIds.map((id) => durableSessionPath(id)),
      ])
      // Stop the event subscriptions before aborting: abort-induced settles cannot
      // capture once the tracker entries are gone, and removeActivity drains any
      // capture that was already in flight.
      const activityHost = deps.getDurableMainHost?.()
      const removedActivityIds = await removeActivityEntries(activityHost, targetIds)
      for (const id of targetIds) await activityHost?.abortConversation(id)
      await replaceActiveDurableSession(index, targetPathSet)
      if (!index) return { changed: 0, indexAvailable: false }
      const changed = await withActivityRestoreOnFailure(
        activityHost,
        targetIds,
        removedActivityIds,
        () =>
          index.markDurableSessionsDeleted(durablePaths, new Date().toISOString(), [
            ...targetPathSet,
          ])
      )
      emitNotificationsChanged()
      for (const dp of durablePaths) await cleanupSessionWorktree(index.database, dp)
      return { changed, indexAvailable: true }
    })

  deps.ipcMain.handle(
    IPC.ARCHIVE_SESSIONS,
    async (_event, raw: unknown): Promise<ArchiveSessionsResult> => {
      const { paths } = archiveSessionsRequestSchema.parse(raw)
      let archived = 0
      let skipped = 0

      const activeFile = deps.getActiveSessionFile()
      const activeCwd = deps.getActiveCwd()
      if (
        activeFile &&
        !isDurableSessionPath(activeFile) &&
        paths.includes(activeFile) &&
        activeCwd
      ) {
        await deps.startSession(activeCwd).catch(() => undefined)
      }

      const durablePaths: string[] = []
      for (const submittedPath of paths) {
        if (isDurableSessionPath(submittedPath)) {
          durablePaths.push(submittedPath)
          continue
        }
        try {
          const filePath = resolveAuthorizedSessionFile(deps.getAgentDir(), submittedPath, [
            '.jsonl',
          ])
          moveSessionFileNoReplace(filePath, `${filePath}.archived`)
          archived++
        } catch (err) {
          skipped++
          deps.emitOutputLine({
            level: 'warn',
            text: `[archive] rename failed: ${String(err)}`,
            ts: Date.now(),
          })
        }
      }
      if (durablePaths.length > 0) {
        await serializeLifecycle(async () => {
          const index = deps.getSessionIndex?.()
          const targetIds = index
            ? await index.listDurableDeletionTargets(durablePaths)
            : durablePaths
                .map((dp) => parseDurableSessionPath(dp))
                .filter((id): id is number => id !== null)
          const targetPathSet = new Set([
            ...durablePaths,
            ...targetIds.map((id) => durableSessionPath(id)),
          ])
          const activityHost = deps.getDurableMainHost?.()
          const removedActivityIds = await removeActivityEntries(activityHost, targetIds)
          for (const id of targetIds) await activityHost?.abortConversation(id)
          await replaceActiveDurableSession(index, targetPathSet)
          if (index) {
            const changed = await withActivityRestoreOnFailure(
              activityHost,
              targetIds,
              removedActivityIds,
              () =>
                index.markDurableSessionsArchived(
                  durablePaths,
                  new Date().toISOString(),
                  notificationPathsFor(durablePaths, targetIds)
                )
            )
            emitNotificationsChanged()
            archived += changed
            skipped += Math.max(0, durablePaths.length - changed)
          } else {
            skipped += durablePaths.length
          }
        })
      }

      await deps.refreshSessionIndex()
      return { archived, skipped }
    }
  )

  deps.ipcMain.handle(IPC.LIST_ARCHIVED_SESSIONS, async (): Promise<ArchivedSessionItem[]> =>
    listArchivedSessions(deps)
  )

  deps.ipcMain.handle(IPC.UNARCHIVE_SESSIONS, async (_event, raw: unknown): Promise<void> => {
    const { paths } = unarchiveSessionsRequestSchema.parse(raw)
    const durablePaths: string[] = []
    for (const submittedPath of paths) {
      if (isDurableSessionPath(submittedPath)) {
        durablePaths.push(submittedPath)
        continue
      }
      try {
        const archivedPath = resolveAuthorizedSessionFile(deps.getAgentDir(), submittedPath, [
          '.jsonl.archived',
        ])
        const originalPath = archivedPath.slice(0, -'.archived'.length)
        moveSessionFileNoReplace(archivedPath, originalPath)
      } catch {
        /* skip */
      }
    }
    if (durablePaths.length > 0) {
      await deps.getSessionIndex?.()?.markDurableSessionsArchived(durablePaths, null)
    }
    await deps.refreshSessionIndex()
  })

  deps.ipcMain.handle(
    IPC.DELETE_SESSIONS,
    async (_event, raw: unknown): Promise<{ deleted: number; failed: number }> => {
      const { paths } = deleteSessionsRequestSchema.parse(raw)
      let deleted = 0
      let failed = 0
      const durablePaths: string[] = []

      for (const submittedPath of paths) {
        if (isDurableSessionPath(submittedPath)) {
          durablePaths.push(submittedPath)
          continue
        }
        try {
          const filePath = resolveAuthorizedSessionFile(deps.getAgentDir(), submittedPath, [
            '.jsonl.archived',
          ])
          await shell.trashItem(filePath)
          deleted++
        } catch (err) {
          console.warn(`[delete-sessions] failed to trash ${submittedPath}: ${String(err)}`)
          failed++
        }
      }
      if (durablePaths.length > 0) {
        const outcome = await deleteDurableSessions(durablePaths)
        if (outcome.indexAvailable) {
          deleted += outcome.changed
          failed += Math.max(0, durablePaths.length - outcome.changed)
        } else {
          failed += durablePaths.length
        }
      }
      await deps.refreshSessionIndex()
      return { deleted, failed }
    }
  )

  deps.ipcMain.handle(
    IPC.DELETE_SESSION,
    async (_event, raw: unknown): Promise<{ deleted: number; failed: number }> => {
      const { path: sessionPath } = deleteSessionRequestSchema.parse(raw)
      let deleted = 0
      let failed = 0

      if (isDurableSessionPath(sessionPath)) {
        const outcome = await deleteDurableSessions([sessionPath])
        if (outcome.indexAvailable) {
          if (outcome.changed > 0) deleted += 1
          else failed += 1
        } else failed++
        await deps.refreshSessionIndex()
        return { deleted, failed }
      }

      try {
        const filePath = resolveAuthorizedSessionFile(deps.getAgentDir(), sessionPath, [
          '.jsonl',
          '.jsonl.archived',
        ])
        if (filePath.endsWith('.jsonl.archived')) {
          await shell.trashItem(filePath)
        } else {
          const archivedPath = `${filePath}.archived`
          moveSessionFileNoReplace(filePath, archivedPath)
          await shell.trashItem(archivedPath)
        }
        deleted++
      } catch (err) {
        console.warn(`[delete-session] failed to delete ${sessionPath}: ${String(err)}`)
        failed++
      }
      await deps.refreshSessionIndex()
      return { deleted, failed }
    }
  )
}
