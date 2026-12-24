import fs from 'node:fs'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { isLinkedWorktreeOf, isWorktree, removeWorktree } from '../git/worktree'
import { verifyWorkspaceTrustManifest } from '../services/workspaceTrustManifest'
import { canonicalizePath } from './sessionEntryUtils'

export interface SessionWorktreeRecord {
  sessionPath: string
  rootCwd: string
  worktreePath: string
  branchName: string
  createdAt: number
}

interface SessionWorktreeRow {
  session_path: string
  root_cwd: string
  worktree_path: string
  branch_name: string
  created_at: number
}

function toRecord(row: SessionWorktreeRow): SessionWorktreeRecord {
  return {
    sessionPath: row.session_path,
    rootCwd: row.root_cwd,
    worktreePath: row.worktree_path,
    branchName: row.branch_name,
    createdAt: Number(row.created_at),
  }
}

export async function upsertSessionWorktree(
  db: SqliteDatabase,
  record: SessionWorktreeRecord
): Promise<void> {
  await db.run(
    `insert into session_worktrees(session_path, root_cwd, worktree_path, branch_name, created_at)
     values (?, ?, ?, ?, ?)
     on conflict(session_path) do update set
       root_cwd = excluded.root_cwd,
       worktree_path = excluded.worktree_path,
       branch_name = excluded.branch_name`,
    record.sessionPath,
    canonicalizePath(record.rootCwd),
    record.worktreePath,
    record.branchName,
    record.createdAt
  )
}

export async function getSessionWorktree(
  db: SqliteDatabase,
  sessionPath: string
): Promise<SessionWorktreeRecord | null> {
  const row = await db.get<SessionWorktreeRow>(
    `select session_path, root_cwd, worktree_path, branch_name, created_at
     from session_worktrees where session_path = ?`,
    sessionPath
  )
  return row ? toRecord(row) : null
}

export async function deleteSessionWorktree(
  db: SqliteDatabase,
  sessionPath: string
): Promise<void> {
  await db.run('delete from session_worktrees where session_path = ?', sessionPath)
}

/** Active worktrees joined with non-deleted sessions (for authorized daemon file/git RPCs). */
export async function listLiveSessionWorktrees(
  db: SqliteDatabase
): Promise<SessionWorktreeRecord[]> {
  const rows = await db.all<SessionWorktreeRow>(
    `select w.session_path, w.root_cwd, w.worktree_path, w.branch_name, w.created_at
     from session_worktrees w
     inner join sessions s on s.path = w.session_path
     where s.deleted_at is null
     order by w.created_at desc`
  )
  return rows.map(toRecord)
}

/**
 * Safely cleans up a session's managed worktree on explicit session deletion.
 * Refuses to delete dirty worktrees; keeps the DB row if skipped so it remains tracked.
 */
export async function cleanupSessionWorktree(
  db: SqliteDatabase,
  sessionPath: string
): Promise<{ removed: boolean; skippedDirty?: boolean; skippedInUse?: boolean }> {
  const wt = await getSessionWorktree(db, sessionPath)
  if (!wt) return { removed: false }
  const survivor = await db.get<{ path: string }>(
    `select path from sessions
     where cwd = ? and path != ? and deleted_at is null limit 1`,
    wt.worktreePath,
    sessionPath
  )
  if (survivor) {
    await upsertSessionWorktree(db, { ...wt, sessionPath: survivor.path })
    await deleteSessionWorktree(db, sessionPath)
    return { removed: false, skippedInUse: true }
  }
  if (!isWorktree(wt.worktreePath)) {
    await deleteSessionWorktree(db, sessionPath)
    return { removed: false }
  }
  const res = await removeWorktree(wt.rootCwd, wt.worktreePath, { force: false })
  if (res.removed) await deleteSessionWorktree(db, sessionPath)
  return res
}

/** Resolves the fallback workspace root when replacing a deleted active session. */
export async function resolveReplacementCwd(
  db: SqliteDatabase | undefined,
  sessionPath: string | null,
  fallbackCwd: string
): Promise<string> {
  if (!db || !sessionPath) return fallbackCwd
  const wt = await getSessionWorktree(db, sessionPath)
  return wt?.rootCwd ?? fallbackCwd
}

export async function loadLiveWorktreeRootMap(db: SqliteDatabase): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  for (const wt of await listLiveSessionWorktrees(db)) {
    try {
      const wtStat = fs.lstatSync(wt.worktreePath)
      if (wtStat.isSymbolicLink() || !wtStat.isDirectory()) continue
    } catch {
      continue
    }
    const wtCanonical = canonicalizePath(wt.worktreePath)
    const rootCanonical = canonicalizePath(wt.rootCwd)
    if (!isLinkedWorktreeOf(wtCanonical, rootCanonical)) continue
    if (!map.has(wtCanonical)) map.set(wtCanonical, rootCanonical)
  }
  return map
}

export function evaluateWorkspaceTrust(
  cwd: string,
  trustedWorkspaces: ReadonlyMap<string, string | null>,
  worktreeRoots: ReadonlyMap<string, string>
): { trusted: boolean; changedKinds: string[] } {
  const canonical = canonicalizePath(cwd)
  if (trustedWorkspaces.has(canonical)) {
    if (isRemoteWorkspaceKey(canonical)) return { trusted: true, changedKinds: [] }
    const res = verifyWorkspaceTrustManifest(trustedWorkspaces.get(canonical) ?? null, canonical)
    return { trusted: res.valid, changedKinds: res.changedKinds }
  }
  const rootCwd = worktreeRoots.get(canonical)
  if (!rootCwd || !trustedWorkspaces.has(rootCwd) || !isLinkedWorktreeOf(canonical, rootCwd)) {
    return { trusted: false, changedKinds: [] }
  }
  if (isRemoteWorkspaceKey(rootCwd)) return { trusted: false, changedKinds: [] }
  const storedJson = trustedWorkspaces.get(rootCwd) ?? null
  const rootRes = verifyWorkspaceTrustManifest(storedJson, rootCwd)
  const wtRes = verifyWorkspaceTrustManifest(storedJson, canonical)
  return {
    trusted: rootRes.valid && wtRes.valid,
    changedKinds: [...new Set([...rootRes.changedKinds, ...wtRes.changedKinds])],
  }
}
