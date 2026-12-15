import type { SqliteDatabase, SqliteValue } from '@earendil-works/chord/sqlite'
import type * as ipc from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import * as trustManifest from '../services/workspaceTrustManifest'
import { canonicalizePath, displayNameForPath } from './sessionEntryUtils'

// ── Internal row types ──────────────────────────────────────────────────────

type WorkspaceRow = {
  path: string
  display_name: string
  last_opened_at: string | null
  session_count: number
}

type SessionRow = {
  path: string
  session_id: string
  cwd: string
  workspace_path: string
  title: string
  created_at: string
  updated_at: string
  message_count: number
  first_message: string
  all_messages_text: string
  parent_session_path: string | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost: number
  entry_count: number
  branch_count: number
  last_model: string
  file_mtime: number
  worktree_branch?: string | null
}

// ── Workspace queries ───────────────────────────────────────────────────────

const UPSERT_WORKSPACE_SQL = `insert into workspaces(path, display_name, last_opened_at)
  values (?, ?, ?)
  on conflict(path) do update set
    display_name = case
      when workspaces.remote_target_id is not null then workspaces.display_name
      else excluded.display_name
    end,
    last_opened_at = excluded.last_opened_at`

const upsertWorkspaceArgs = (workspacePath: string): [string, string, string] => [
  workspacePath,
  displayNameForPath(workspacePath),
  new Date().toISOString(),
]

export async function upsertWorkspace(db: SqliteDatabase, cwd: string): Promise<string> {
  const workspacePath = canonicalizePath(cwd)
  await db.run(UPSERT_WORKSPACE_SQL, ...upsertWorkspaceArgs(workspacePath))
  return workspacePath
}

export async function setWorkspaceTrust(
  db: SqliteDatabase,
  cwd: string,
  trusted: boolean,
  expectedManifestJson?: string
): Promise<ipc.WorkspaceTrustResult & { manifestJson: string | null }> {
  const workspacePath = canonicalizePath(cwd)
  const trustedAt = trusted ? new Date().toISOString() : null
  let manifestJson: string | null = null
  if (trusted && !isRemoteWorkspaceKey(workspacePath)) {
    const manifest = trustManifest.computeWorkspaceTrustManifest(workspacePath)
    if (manifest.incompleteReasons.length > 0) {
      throw new Error(`Cannot trust workspace: ${manifest.incompleteReasons.join('; ')}`)
    }
    const current = trustManifest.serializeTrustManifest(manifest)
    if (expectedManifestJson !== undefined && current !== expectedManifestJson) {
      throw new Error(
        'Workspace configuration changed while awaiting trust confirmation. Review and try again.'
      )
    }
    manifestJson = expectedManifestJson ?? current
  }
  await db.transaction(async (tx) => {
    await tx.run(UPSERT_WORKSPACE_SQL, ...upsertWorkspaceArgs(workspacePath))
    await tx.run(
      'update workspaces set trusted_at = ?, trusted_manifest_json = ? where path = ?',
      trustedAt,
      manifestJson,
      workspacePath
    )
  })
  return { cwd: workspacePath, trusted, trustedAt, manifestJson }
}

export async function isWorkspaceTrusted(db: SqliteDatabase, cwd: string): Promise<boolean> {
  const workspacePath = canonicalizePath(cwd)
  const row = await db.get<{ trusted_at: string | null }>(
    'select trusted_at from workspaces where path = ?',
    workspacePath
  )
  return Boolean(row?.trusted_at)
}

export async function loadTrustedWorkspaces(
  db: SqliteDatabase
): Promise<Map<string, string | null>> {
  const rows = await db.all<{ path: string; trusted_manifest_json: string | null }>(
    'select path, trusted_manifest_json from workspaces where trusted_at is not null'
  )
  return new Map(rows.map((row) => [row.path, row.trusted_manifest_json]))
}

export async function loadSessionTitles(
  db: SqliteDatabase,
  workspacePath?: string
): Promise<Map<string, string>> {
  const rows = workspacePath
    ? await db.all<{ path: string; title: string }>(
        'select path, title from sessions where deleted_at is null and workspace_path = ?',
        workspacePath
      )
    : await db.all<{ path: string; title: string }>(
        'select path, title from sessions where deleted_at is null'
      )
  const map = new Map<string, string>()
  for (const row of rows) map.set(row.path, row.title)
  return map
}

export async function getLastWorkspace(db: SqliteDatabase): Promise<string | null> {
  const row = await db.get<{ path: string }>(
    `select path from workspaces
     where last_opened_at is not null
     order by last_opened_at desc
     limit 1`
  )
  return row?.path ?? null
}

export async function listWorkspaces(db: SqliteDatabase): Promise<ipc.WorkspaceInfo[]> {
  const rows = await db.all<WorkspaceRow>(
    `select w.path, w.display_name, w.last_opened_at,
       count(s.path) as session_count
     from workspaces w
     left join sessions s
       on s.workspace_path = w.path
       and s.owner_task_id is null
       and s.deleted_at is null
       and s.archived_at is null
       and s.is_branch_head = 1
     where w.last_opened_at is not null
     group by w.path
     order by w.last_opened_at desc, w.display_name asc`
  )

  return rows.map((row) => ({
    path: row.path,
    displayName: row.display_name,
    lastOpenedAt: row.last_opened_at,
    sessionCount: Number(row.session_count),
  }))
}

export async function deleteMissingSessions(
  db: SqliteDatabase,
  seenPaths: Set<string>,
  workspacePath?: string
): Promise<void> {
  const seen = [...seenPaths]
  // Preserve durable-native conversations (they are not backed by JSONL files on disk).
  const where: string[] = ['durable_conversation_id is null']
  const params: SqliteValue[] = []

  if (seen.length > 0) {
    where.push(`path not in (${seen.map(() => '?').join(',')})`)
    params.push(...seen)
  }
  if (workspacePath) {
    where.push('workspace_path = ?')
    params.push(workspacePath)
  }
  if (seen.length === 0 && !workspacePath) return

  await db.run(`delete from sessions where ${where.join(' and ')}`, ...params)
}

// ── Preference queries ──────────────────────────────────────────────────────

export async function loadAllPrefs(db: SqliteDatabase): Promise<Map<string, string>> {
  const rows = await db.all<{ key: string; value: string }>('select key, value from prefs')
  const map = new Map<string, string>()
  for (const row of rows) map.set(row.key, row.value)
  return map
}

export async function getPref(db: SqliteDatabase, key: string): Promise<string | null> {
  const row = await db.get<{ value: string }>('select value from prefs where key = ?', key)
  return row?.value ?? null
}

export async function setPref(db: SqliteDatabase, key: string, value: string): Promise<void> {
  await db.run(
    `insert into prefs(key, value) values (?, ?)
     on conflict(key) do update set value = excluded.value`,
    key,
    value
  )
}

// ── Session listing ─────────────────────────────────────────────────────────

export async function listSessions(
  db: SqliteDatabase,
  options: ipc.SessionListOptions = {},
  activeSessionPath?: string | null,
  workspacePath?: string
): Promise<ipc.SessionListItem[]> {
  const showRecent = options.showRecent ?? true
  const recentDays = options.recentDays ?? 30
  const sortBy = options.sortBy ?? 'created'
  const query = options.query?.trim().toLowerCase()
  const limit = options.limit ? Math.min(Math.max(options.limit, 1), 500) : null
  const offset = options.offset ? Math.max(options.offset, 0) : 0

  // Invariant #4: hide subagent child conversations (`owner_task_id IS NOT NULL`), plus archived/deleted
  // and non-head branches from `navigate_tree`.
  const where: string[] = [
    'owner_task_id is null',
    'deleted_at is null',
    'archived_at is null',
    'is_branch_head = 1',
    'path not in (select imported_from_jsonl from sessions where imported_from_jsonl is not null)',
  ]
  const params: SqliteValue[] = []

  if (workspacePath) {
    where.push('workspace_path = ?')
    params.push(workspacePath)
  }
  if (showRecent) {
    where.push('updated_at >= ?')
    params.push(new Date(Date.now() - recentDays * 24 * 60 * 60 * 1000).toISOString())
  }
  if (query) {
    where.push('(lower(title) like ? or lower(cwd) like ? or lower(first_message) like ?)')
    const pattern = `%${query}%`
    params.push(pattern, pattern, pattern)
  }

  const orderBy =
    sortBy === 'updated' ? 'updated_at desc, created_at desc' : 'created_at desc, updated_at desc'

  let limitClause = ''
  if (limit !== null) {
    limitClause = 'limit ? offset ?'
    params.push(limit, offset)
  }

  const rows = await db.all<SessionRow>(
    `select
       path, session_id, cwd, workspace_path, title, created_at, updated_at,
       message_count, first_message, '' as all_messages_text, parent_session_path,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost,
       entry_count, branch_count, last_model,
       (select branch_name from session_worktrees w where w.session_path = sessions.path)
         as worktree_branch
     from sessions
     where ${where.join(' and ')}
     order by ${orderBy}
     ${limitClause}`,
    ...params
  )

  return rows.map((row) => ({
    path: row.path,
    id: row.session_id,
    cwd: row.cwd,
    workspacePath: row.workspace_path,
    workspaceName: displayNameForPath(row.workspace_path),
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: Number(row.message_count),
    firstMessage: row.first_message,
    parentSessionPath: row.parent_session_path,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadTokens: Number(row.cache_read_tokens),
    cacheWriteTokens: Number(row.cache_write_tokens),
    cost: Number(row.cost),
    entryCount: Number(row.entry_count),
    branchCount: Number(row.branch_count),
    lastModel: row.last_model ?? '',
    worktreeBranch: row.worktree_branch ?? null,
    active: activeSessionPath === row.path,
  }))
}
