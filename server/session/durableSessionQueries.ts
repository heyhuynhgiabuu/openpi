import type { SqliteDatabase, SqliteExecutor } from '@earendil-works/chord/sqlite'

/**
 * Durable-session metadata and lifecycle queries on the unified `sessions` table.
 */

export interface DurableSessionMeta {
  rootConversationId: number | null
  ownerTaskId: number | null
  deleted: boolean
  archived: boolean
  workspacePath: string
}

export async function loadDurableSessionMeta(
  db: SqliteDatabase
): Promise<Map<string, DurableSessionMeta>> {
  const rows = await db.all<{
    path: string
    root_conversation_id: number | null
    owner_task_id: number | null
    deleted_at: string | null
    archived_at: string | null
    workspace_path: string
  }>(
    'select path, root_conversation_id, owner_task_id, deleted_at, archived_at, workspace_path from sessions where durable_conversation_id is not null'
  )
  const map = new Map<string, DurableSessionMeta>()
  for (const row of rows) {
    map.set(row.path, {
      rootConversationId:
        row.root_conversation_id != null ? Number(row.root_conversation_id) : null,
      ownerTaskId: row.owner_task_id != null ? Number(row.owner_task_id) : null,
      deleted: row.deleted_at !== null,
      archived: row.archived_at !== null,
      workspacePath: row.workspace_path,
    })
  }
  return map
}

export interface ArchivedSessionFilter {
  readonly registeredWorkspacesOnly?: boolean
}

export async function listArchivedDurableSessions(
  db: SqliteDatabase,
  filter?: ArchivedSessionFilter
): Promise<Array<{ path: string; title: string; workspacePath: string; archivedAt: string }>> {
  const registeredClause = filter?.registeredWorkspacesOnly
    ? 'and exists (select 1 from workspaces w where w.path = sessions.workspace_path and w.last_opened_at is not null)'
    : ''
  const rows = await db.all<{
    path: string
    title: string
    workspace_path: string
    archived_at: string
  }>(
    `select path, title, workspace_path, archived_at from sessions
     where durable_conversation_id is not null
       and archived_at is not null
       and deleted_at is null
       and is_branch_head = 1
       ${registeredClause}
     order by archived_at desc`
  )
  return rows.map((row) => ({
    path: row.path,
    title: row.title,
    workspacePath: row.workspace_path,
    archivedAt: row.archived_at,
  }))
}

export async function updateDurableSessionsArchived(
  db: SqliteExecutor,
  paths: readonly string[],
  archivedAt: string | null
): Promise<number> {
  if (paths.length === 0) return 0
  const ph = paths.map(() => '?').join(', ')
  // Cascade only to non-head sibling branches (`is_branch_head = 0`) and subagent child rows
  // (`owner_task_id is not null`) so pre-migration forks (`is_branch_head = 1, owner_task_id is null`)
  // stay independent.
  return db.runCounted(
    `update sessions set archived_at = ?
     where durable_conversation_id is not null and deleted_at is null and (
       (path in (${ph}) and owner_task_id is null)
       or (
         (is_branch_head = 0 or owner_task_id is not null)
         and coalesce(root_conversation_id, durable_conversation_id) in (
           select coalesce(root_conversation_id, durable_conversation_id) from sessions
           where path in (${ph}) and durable_conversation_id is not null and owner_task_id is null
         )
       )
     )`,
    archivedAt,
    ...paths,
    ...paths
  )
}

export function markDurableSessionsArchived(
  db: SqliteDatabase,
  paths: readonly string[],
  archivedAt: string | null
): Promise<number> {
  return updateDurableSessionsArchived(db, paths, archivedAt)
}

export async function listDurableDeletionTargets(
  db: SqliteDatabase,
  paths: readonly string[]
): Promise<number[]> {
  if (paths.length === 0) return []
  const ph = paths.map(() => '?').join(', ')
  const rows = await db.all<{ durable_conversation_id: number }>(
    `select distinct durable_conversation_id from sessions
     where durable_conversation_id is not null and deleted_at is null and (
       (path in (${ph}) and owner_task_id is null)
       or (
         (is_branch_head = 0 or owner_task_id is not null)
         and coalesce(root_conversation_id, durable_conversation_id) in (
           select coalesce(root_conversation_id, durable_conversation_id) from sessions
           where path in (${ph}) and durable_conversation_id is not null and owner_task_id is null
         )
       )
     )`,
    ...paths,
    ...paths
  )
  return rows.map((row) => Number(row.durable_conversation_id))
}

export async function updateDurableSessionsDeleted(
  db: SqliteExecutor,
  paths: readonly string[],
  deletedAt: string
): Promise<number> {
  if (paths.length === 0) return 0
  const ph = paths.map(() => '?').join(', ')
  return db.runCounted(
    `update sessions set deleted_at = ?
     where durable_conversation_id is not null and deleted_at is null and (
       (path in (${ph}) and owner_task_id is null)
       or (
         (is_branch_head = 0 or owner_task_id is not null)
         and coalesce(root_conversation_id, durable_conversation_id) in (
           select coalesce(root_conversation_id, durable_conversation_id) from sessions
           where path in (${ph}) and durable_conversation_id is not null and owner_task_id is null
         )
       )
     )`,
    deletedAt,
    ...paths,
    ...paths
  )
}

export async function markDurableSessionsDeleted(
  db: SqliteDatabase,
  paths: readonly string[],
  deletedAt: string
): Promise<number> {
  let changes = 0
  await db.transaction(async (tx) => {
    changes = await updateDurableSessionsDeleted(tx, paths, deletedAt)
  })
  return changes
}

export async function setDurableBranchHead(
  db: SqliteDatabase,
  rootConversationId: number,
  activeConversationId: number
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.run(
      `update sessions
       set is_branch_head = case when durable_conversation_id = ? then 1 else 0 end
       where root_conversation_id = ?
         and owner_task_id is null
         and deleted_at is null
         and durable_conversation_id is not null`,
      activeConversationId,
      rootConversationId
    )
  })
}

export async function listInactiveDurableConversationIds(db: SqliteDatabase): Promise<number[]> {
  const rows = await db.all<{ durable_conversation_id: number }>(
    `select distinct durable_conversation_id from sessions
     where durable_conversation_id is not null
       and (archived_at is not null or deleted_at is not null)`
  )
  return rows.map((row) => Number(row.durable_conversation_id))
}

export async function listDurableBranchIds(
  db: SqliteDatabase,
  rootConversationId: number
): Promise<number[]> {
  const rows = await db.all<{ durable_conversation_id: number }>(
    `select durable_conversation_id from sessions
     where root_conversation_id = ?
       and owner_task_id is null
       and deleted_at is null
       and durable_conversation_id is not null
     order by durable_conversation_id asc`,
    rootConversationId
  )
  return rows.map((row) => Number(row.durable_conversation_id))
}

export interface ResolvedParentSessionInfo {
  parentSessionPath: string
  parentSessionTitle: string | null
  parentSessionAvailable: boolean
  parentSessionArchived: boolean
}

export async function resolveParentSessionInfo(
  db: SqliteDatabase,
  sessionPath: string,
  fallbackParentPath?: string | null
): Promise<ResolvedParentSessionInfo | null> {
  const selfRow = await db.get<{ parent_session_path: string | null }>(
    'select parent_session_path from sessions where path = ?',
    sessionPath
  )
  const rawParentPath = selfRow?.parent_session_path ?? fallbackParentPath ?? null
  if (!rawParentPath) return null

  const parentRow = await db.get<{
    path: string
    title: string | null
    is_branch_head: number | null
    root_conversation_id: number | null
    archived_at: string | null
    deleted_at: string | null
  }>(
    `select path, title, is_branch_head, root_conversation_id, archived_at, deleted_at
     from sessions where path = ?`,
    rawParentPath
  )

  let resolved: {
    path: string
    title: string | null
    archived_at: string | null
    deleted_at: string | null
  } | null = parentRow ?? null

  if (
    parentRow &&
    Number(parentRow.is_branch_head) === 0 &&
    parentRow.root_conversation_id != null
  ) {
    const headRow = await db.get<{
      path: string
      title: string | null
      archived_at: string | null
      deleted_at: string | null
    }>(
      `select path, title, archived_at, deleted_at
       from sessions
       where root_conversation_id = ?
         and is_branch_head = 1
         and owner_task_id is null
         and deleted_at is null
       order by durable_conversation_id desc
       limit 1`,
      parentRow.root_conversation_id
    )
    if (headRow) resolved = headRow
  }

  return {
    parentSessionPath: resolved?.path ?? rawParentPath,
    parentSessionTitle: resolved?.title ?? null,
    parentSessionArchived: Boolean(
      resolved && resolved.deleted_at === null && resolved.archived_at !== null
    ),
    parentSessionAvailable: Boolean(
      resolved && resolved.deleted_at === null && resolved.archived_at === null
    ),
  }
}
