/**
 * archivedList.ts — read model for the archived-session modal: durable rows
 * from SQLite plus legacy .jsonl.archived files under the Pi sessions root.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ArchivedSessionItem } from '../../src/lib/ipc'
import { displayNameForPath } from './sessionEntryUtils'
import type { SessionIndexStore } from './sessionIndex'
import { resolveAuthorizedSessionFile } from './sessionPath'

interface ArchivedSessionListDeps {
  getAgentDir: () => string
  getSessionIndex?: () => SessionIndexStore | null
}

/** List durable archived rows plus legacy .jsonl.archived files, newest first. */
export async function listArchivedSessions(
  deps: ArchivedSessionListDeps
): Promise<ArchivedSessionItem[]> {
  const sessionsDir = path.join(deps.getAgentDir(), 'sessions')
  const results: ArchivedSessionItem[] = []

  const durableArchived = (await deps.getSessionIndex?.()?.listArchivedDurableSessions()) ?? []
  for (const item of durableArchived) {
    const parsedTime = Date.parse(item.archivedAt)
    results.push({
      archivedPath: item.path,
      originalPath: item.path,
      title: item.title,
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
      const title = path.basename(originalPath).replace(/\.jsonl$/, '') || 'Untitled session'
      results.push({ archivedPath, originalPath, title, workspaceName, archivedAt: mtime })
    }
  }

  return results.sort((a, b) => b.archivedAt - a.archivedAt)
}
