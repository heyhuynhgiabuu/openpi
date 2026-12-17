import path from 'node:path'
import type { SqliteExecutor } from '@earendil-works/chord/sqlite'
import {
  conversationMessageCount,
  firstUserMessage,
  firstUserMessageRaw,
  latestModel,
  latestSessionName,
  parseSessionFile,
  type SessionInfo,
  usageIndexEntryType,
  usageTotals,
} from './sessionEntries'
import { sanitizeSessionTitle } from '../../src/lib/sessionTitle'
import { canonicalizePath, displayNameForPath, toIso, truncate } from './sessionEntryUtils'
import { countBranches } from './sessionTree'
import { usageMetricsByEntryId } from './sessionUsage'

export interface DurableSessionIndexInput {
  path: string
  sessionId: string
  cwd: string
  /** Optional parent workspace path (used when `cwd` is an isolated Git worktree). */
  workspacePath?: string
  title: string
  createdAt: string
  updatedAt: string
  durableConversationId: number
  rootConversationId?: number | null
  ownerTaskId?: number | null
  parentSessionPath?: string | null
  importedFromJsonl?: string | null
  isBranchHead?: boolean
  lastModel?: string
  messageCount?: number
  firstMessage?: string
}

export async function upsertJsonlSessionRow(
  tx: SqliteExecutor,
  info: SessionInfo,
  usageIndexVersion: number,
  onInvalidated: (sessionPath: string) => void
): Promise<void> {
  const newMtime = info.modified.getTime()

  const existing = await tx.get<{ file_mtime: number; usage_index_version: number }>(
    'select file_mtime, usage_index_version from sessions where path = ?',
    info.path
  )
  if (
    existing &&
    Number(existing.file_mtime) >= newMtime &&
    Number(existing.usage_index_version) >= usageIndexVersion
  ) {
    return
  }

  onInvalidated(info.path)

  const parsed = parseSessionFile(info.path)
  const header = parsed.header
  const entries = parsed.entries
  const headerCwd = typeof header?.cwd === 'string' ? header.cwd : ''
  const cwd = info.cwd || headerCwd
  const workspacePath = cwd ? canonicalizePath(cwd) : ''
  if (workspacePath) {
    await tx.run(
      `insert into workspaces(path, display_name, last_opened_at)
       values (?, ?, coalesce((select last_opened_at from workspaces where path = ?), null))
       on conflict(path) do update set
         display_name = case
           when workspaces.remote_target_id is not null then workspaces.display_name
           else excluded.display_name
         end`,
      workspacePath,
      displayNameForPath(workspacePath),
      workspacePath
    )
  }

  const sessionName = latestSessionName(entries)
  const firstMessage = info.firstMessage || firstUserMessage(entries)
  const sanitizedFirst = sanitizeSessionTitle(info.firstMessage || firstUserMessageRaw(entries))
  const usage = usageTotals(entries)
  const title =
    sessionName ||
    info.name ||
    (sanitizedFirst ? truncate(sanitizedFirst, 70) : '') ||
    'Untitled session'
  const branchCount = countBranches(entries)
  const lastModelId = latestModel(entries)

  await tx.run(
    `insert into sessions(
       path, session_id, cwd, workspace_path, title, created_at, updated_at,
       message_count, first_message, all_messages_text, parent_session_path,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       cost, entry_count, branch_count, last_model, file_mtime, usage_index_version
     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(path) do update set
       session_id = excluded.session_id,
       cwd = excluded.cwd,
       workspace_path = excluded.workspace_path,
       title = excluded.title,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       message_count = excluded.message_count,
       first_message = excluded.first_message,
       all_messages_text = excluded.all_messages_text,
       parent_session_path = excluded.parent_session_path,
       input_tokens = excluded.input_tokens,
       output_tokens = excluded.output_tokens,
       cache_read_tokens = excluded.cache_read_tokens,
       cache_write_tokens = excluded.cache_write_tokens,
       cost = excluded.cost,
       entry_count = excluded.entry_count,
       branch_count = excluded.branch_count,
       last_model = excluded.last_model,
       file_mtime = excluded.file_mtime,
       usage_index_version = excluded.usage_index_version`,
    info.path,
    info.id || (typeof header?.id === 'string' ? header.id : path.basename(info.path)),
    cwd,
    workspacePath,
    title,
    toIso(info.created),
    toIso(info.modified),
    info.messageCount || conversationMessageCount(entries),
    firstMessage,
    '',
    info.parentSessionPath ??
      (typeof header?.parentSession === 'string' ? header.parentSession : null),
    usage.inputTokens,
    usage.outputTokens,
    usage.cacheReadTokens,
    usage.cacheWriteTokens,
    usage.cost,
    entries.length,
    branchCount,
    lastModelId,
    newMtime,
    usageIndexVersion
  )

  const usageByEntryId = usageMetricsByEntryId(entries)
  for (const entry of entries) {
    const entryUsage = usageByEntryId.get(entry.id)
    await tx.run(
      `insert into session_entries(
         session_path, entry_id, parent_id, type, timestamp,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         total_tokens, duration_ms, cost, model, provider
       ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict(session_path, entry_id) do update set
         parent_id = excluded.parent_id,
         type = excluded.type,
         timestamp = excluded.timestamp,
         input_tokens = excluded.input_tokens,
         output_tokens = excluded.output_tokens,
         cache_read_tokens = excluded.cache_read_tokens,
         cache_write_tokens = excluded.cache_write_tokens,
         total_tokens = excluded.total_tokens,
         duration_ms = excluded.duration_ms,
         cost = excluded.cost,
         model = excluded.model,
         provider = excluded.provider`,
      info.path,
      entry.id,
      entry.parentId ?? null,
      entryUsage?.rowType ?? usageIndexEntryType(entry),
      entry.timestamp ?? new Date().toISOString(),
      entryUsage?.inputTokens ?? 0,
      entryUsage?.outputTokens ?? 0,
      entryUsage?.cacheReadTokens ?? 0,
      entryUsage?.cacheWriteTokens ?? 0,
      entryUsage?.totalTokens ?? 0,
      entryUsage?.durationMs ?? 0,
      entryUsage?.cost ?? 0,
      entryUsage?.model ?? '',
      entryUsage?.provider ?? ''
    )
  }
}

export async function upsertDurableSessionRow(
  tx: SqliteExecutor,
  input: DurableSessionIndexInput
): Promise<void> {
  const rawWorkspace = (input.workspacePath ?? input.cwd).trim()
  const workspacePath = rawWorkspace ? canonicalizePath(rawWorkspace) : ''
  if (!workspacePath) {
    throw new Error('Durable session requires a non-empty workspace cwd')
  }
  await tx.run(
    `insert into workspaces(path, display_name, last_opened_at)
     values (?, ?, coalesce((select last_opened_at from workspaces where path = ?), null))
     on conflict(path) do update set
       display_name = case
         when workspaces.remote_target_id is not null then workspaces.display_name
         else excluded.display_name
       end`,
    workspacePath,
    displayNameForPath(workspacePath),
    workspacePath
  )
  const explicitHead = input.isBranchHead === undefined ? null : input.isBranchHead ? 1 : 0
  await tx.run(
    `insert into sessions(
       path, session_id, cwd, workspace_path, title, created_at, updated_at,
       message_count, first_message, last_model,
       durable_conversation_id, root_conversation_id, owner_task_id, parent_session_path,
       imported_from_jsonl, is_branch_head
     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(path) do update set
       title = excluded.title,
       updated_at = excluded.updated_at,
       message_count = excluded.message_count,
       -- First non-empty value wins: after a compaction the context no longer holds the real first message.
       first_message = case when sessions.first_message = '' then excluded.first_message else sessions.first_message end,
       last_model = excluded.last_model,
       durable_conversation_id = excluded.durable_conversation_id,
       root_conversation_id = coalesce(sessions.root_conversation_id, excluded.root_conversation_id),
       owner_task_id = excluded.owner_task_id,
       parent_session_path = coalesce(excluded.parent_session_path, sessions.parent_session_path),
       imported_from_jsonl = coalesce(excluded.imported_from_jsonl, sessions.imported_from_jsonl),
       is_branch_head = coalesce(?, sessions.is_branch_head)`,
    input.path,
    input.sessionId,
    input.cwd,
    workspacePath,
    input.title,
    input.createdAt,
    input.updatedAt,
    input.messageCount ?? 0,
    input.firstMessage ?? '',
    input.lastModel ?? '',
    input.durableConversationId,
    input.rootConversationId ?? input.durableConversationId,
    input.ownerTaskId ?? null,
    input.parentSessionPath ?? null,
    input.importedFromJsonl ?? null,
    explicitHead ?? 1,
    explicitHead
  )
}
