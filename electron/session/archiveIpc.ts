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
import type { DurableMainHost } from './durableMainHost'
import { durableSessionPath, isDurableSessionPath, parseDurableSessionPath } from './durablePath'
import type { NotificationStore } from './notificationStore'
import type { SessionIndexStore } from './sessionIndex'
import { moveSessionFileNoReplace, resolveAuthorizedSessionFile } from './sessionPath'
import { cleanupSessionWorktree, resolveReplacementCwd } from './worktreeStore'

interface SessionArchiveIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getSessionIndex?: () => SessionIndexStore | null
  getDurableMainHost?: () => DurableMainHost | null
  getNotificationStore?: () => NotificationStore | null
  emitNotificationsChanged?: () => Promise<void> | void
  getActiveSessionFile: () => string | null
  getActiveCwd: () => string | null
  startSession: (cwd: string) => Promise<void>
  refreshSessionIndex: () => Promise<void>
  emitOutputLine: (line: OutputLine) => void
}

export function registerSessionArchiveIpc(deps: SessionArchiveIpcDeps): void {
  const removeActivityEntries = async (conversationIds: readonly number[]): Promise<void> => {
    const host = deps.getDurableMainHost?.()
    if (!host) return
    // Visibility cleanup is best-effort: the archive/delete mutation is the
    // authoritative operation and must not fail because the host is closing.
    await Promise.all(conversationIds.map((id) => host.removeActivity(id).catch(() => undefined)))
  }

  const deleteNotificationRows = async (sessionPaths: readonly string[]): Promise<void> => {
    const store = deps.getNotificationStore?.()
    if (!store || sessionPaths.length === 0) return
    // Unlike activity visibility, persisted rows are lifecycle state: a sqlite
    // failure surfaces here rather than silently leaving dead sessions in the inbox.
    await store.deleteBySessionPaths(sessionPaths)
    try {
      void Promise.resolve(deps.emitNotificationsChanged?.()).catch(() => undefined)
    } catch {
      // Renderer refresh is best-effort once lifecycle state is already deleted.
    }
  }

  const notificationPathsFor = (
    submittedPaths: readonly string[],
    conversationIds: readonly number[]
  ): string[] => [
    ...new Set([...submittedPaths, ...conversationIds.map((id) => durableSessionPath(id))]),
  ]

  deps.ipcMain.handle(
    IPC.ARCHIVE_SESSIONS,
    async (_event, raw: unknown): Promise<ArchiveSessionsResult> => {
      const { paths } = archiveSessionsRequestSchema.parse(raw)
      let archived = 0
      let skipped = 0

      const activeFile = deps.getActiveSessionFile()
      const activeCwd = deps.getActiveCwd()
      const willArchiveActive = activeFile != null && paths.includes(activeFile)
      if (willArchiveActive && activeCwd) {
        try {
          await deps.startSession(activeCwd)
        } catch {
          /* non-fatal */
        }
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
        const index = deps.getSessionIndex?.()
        if (index) {
          // The archival query cascades to the same non-head/child rows this
          // target lookup returns; clear every cascaded conversation's entry.
          const activityIds = await index.listDurableDeletionTargets(durablePaths)
          const changed = await index.markDurableSessionsArchived(
            durablePaths,
            new Date().toISOString()
          )
          await deleteNotificationRows(notificationPathsFor(durablePaths, activityIds))
          await removeActivityEntries(activityIds)
          archived += changed
          skipped += Math.max(0, durablePaths.length - changed)
        } else {
          skipped += durablePaths.length
        }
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
        for (const id of targetIds) {
          await deps.getDurableMainHost?.()?.abortConversation(id)
        }
        const activeFile = deps.getActiveSessionFile()
        const activeCwd = deps.getActiveCwd()
        if (activeFile && targetPathSet.has(activeFile) && activeCwd) {
          const nextCwd = await resolveReplacementCwd(index?.database, activeFile, activeCwd)
          await deps.startSession(nextCwd).catch(() => undefined)
        }
        if (index) {
          const changed = await index.markDurableSessionsDeleted(
            durablePaths,
            new Date().toISOString()
          )
          await deleteNotificationRows([...targetPathSet])
          await removeActivityEntries(targetIds)
          for (const dp of durablePaths) await cleanupSessionWorktree(index.database, dp)
          deleted += changed
          failed += Math.max(0, durablePaths.length - changed)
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
        const sessionIndex = deps.getSessionIndex?.()
        const targetIds = sessionIndex
          ? await sessionIndex.listDurableDeletionTargets([sessionPath])
          : (() => {
              const id = parseDurableSessionPath(sessionPath)
              return id !== null ? [id] : []
            })()
        const targetPathSet = new Set([
          sessionPath,
          ...targetIds.map((id) => durableSessionPath(id)),
        ])
        for (const id of targetIds) {
          await deps.getDurableMainHost?.()?.abortConversation(id)
        }
        const activeFile = deps.getActiveSessionFile()
        const activeCwd = deps.getActiveCwd()
        if (activeFile && targetPathSet.has(activeFile) && activeCwd) {
          const nextCwd = await resolveReplacementCwd(sessionIndex?.database, activeFile, activeCwd)
          await deps.startSession(nextCwd).catch(() => undefined)
        }
        if (sessionIndex) {
          const changed = await sessionIndex.markDurableSessionsDeleted(
            [sessionPath],
            new Date().toISOString()
          )
          await deleteNotificationRows([...targetPathSet])
          await removeActivityEntries(targetIds)
          await cleanupSessionWorktree(sessionIndex.database, sessionPath)
          if (changed > 0) deleted += 1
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
