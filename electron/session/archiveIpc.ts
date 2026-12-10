import fs from 'node:fs'
import path from 'node:path'
import { type IpcMain, shell } from 'electron'
import type { ArchivedSessionItem, ArchiveSessionsResult, OutputLine } from '../../src/lib/ipc'
import {
  archiveSessionsRequestSchema,
  deleteSessionRequestSchema,
  deleteSessionsRequestSchema,
  IPC,
  unarchiveSessionsRequestSchema,
} from '../../src/lib/ipc'
import type { DurableMainHost } from './durableMainHost'
import { durableSessionPath, isDurableSessionPath, parseDurableSessionPath } from './durablePath'
import { displayNameForPath } from './sessionEntryUtils'
import type { SessionIndexStore } from './sessionIndex'
import { moveSessionFileNoReplace, resolveAuthorizedSessionFile } from './sessionPath'
import { cleanupSessionWorktree, resolveReplacementCwd } from './worktreeStore'

interface SessionArchiveIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getSessionIndex?: () => SessionIndexStore | null
  getDurableMainHost?: () => DurableMainHost | null
  getActiveSessionFile: () => string | null
  getActiveCwd: () => string | null
  startSession: (cwd: string) => Promise<void>
  refreshSessionIndex: () => Promise<void>
  emitOutputLine: (line: OutputLine) => void
}

export function registerSessionArchiveIpc(deps: SessionArchiveIpcDeps): void {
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
          const changed = await index.markDurableSessionsArchived(
            durablePaths,
            new Date().toISOString()
          )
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

  deps.ipcMain.handle(IPC.LIST_ARCHIVED_SESSIONS, async (): Promise<ArchivedSessionItem[]> => {
    const sessionsDir = path.join(deps.getAgentDir(), 'sessions')
    const results: ArchivedSessionItem[] = []

    const durableArchived = (await deps.getSessionIndex?.()?.listArchivedDurableSessions()) ?? []
    for (const item of durableArchived) {
      const parsedTime = Date.parse(item.archivedAt)
      results.push({
        archivedPath: item.path,
        originalPath: item.path,
        workspaceName: displayNameForPath(item.workspacePath),
        archivedAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
      })
    }

    let subdirs: string[]
    try {
      subdirs = fs.readdirSync(sessionsDir)
    } catch {
      return results.sort((a, b) => b.archivedAt - a.archivedAt)
    }

    for (const dirName of subdirs) {
      const dirPath = path.join(sessionsDir, dirName)
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(dirPath)
      } catch {
        continue
      }
      if (!stat.isDirectory()) continue

      let files: string[]
      try {
        files = fs.readdirSync(dirPath)
      } catch {
        continue
      }

      for (const file of files) {
        if (!file.endsWith('.jsonl.archived')) continue
        const submittedPath = path.join(dirPath, file)
        let archivedPath: string
        let mtime: number
        try {
          archivedPath = resolveAuthorizedSessionFile(deps.getAgentDir(), submittedPath, [
            '.jsonl.archived',
          ])
          mtime = fs.lstatSync(archivedPath).mtimeMs
        } catch {
          continue
        }
        const originalPath = archivedPath.slice(0, -'.archived'.length)
        const inner = dirName.replace(/^--/, '').replace(/--$/, '')
        const segments = inner.split('-').filter((segment) => segment.length > 0)
        const workspaceName = segments[segments.length - 1] ?? dirName
        results.push({ archivedPath, originalPath, workspaceName, archivedAt: mtime })
      }
    }

    return results.sort((a, b) => b.archivedAt - a.archivedAt)
  })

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
