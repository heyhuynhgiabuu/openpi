/**
 * Pure model for the sessions sidebar: search, activity triage, pinning and
 * grouping. A session appears in exactly one section — attention wins over
 * pinned, and pinned wins over recent.
 *
 * Needs attention is built from the activity entries, not the session list:
 * the list is scoped to the selected workspace while entries are not, so a
 * session erroring or waiting in another workspace must still surface. Entries
 * whose session is listed merge with that row; the rest synthesize a minimal
 * row from what the entry carries (title, workspace label, status time).
 * Archived sessions need no filtering here: the main-process tracker only
 * subscribes to conversations open in the durable harness, and an archived
 * session can't be (re)opened — it can't gain live activity. The one gap, a
 * session archived while still open this run, is pre-existing tracker
 * behavior (see electron/session/durableActivity.ts), not this model's concern.
 */
import fuzzysort from 'fuzzysort'
import type { ActivityEntry, SessionListItem } from './ipc'
import { ACTIVITY_STATUS_RANK, NOTABLE_ACTIVITY_STATUSES } from './ipc'
import type { GroupMode, SessionGroup } from '../types/session'
import { groupSessions } from './sessionView'

export interface SidebarModelOptions {
  sessions: SessionListItem[]
  activity: ActivityEntry[]
  pinned: ReadonlySet<string>
  query: string
  groupBy: GroupMode
}

export interface SidebarSection {
  key: 'attention' | 'pinned' | 'recent'
  label: string
  groups: SessionGroup[]
}

export function buildSidebarSections(options: SidebarModelOptions): SidebarSection[] {
  const filtered = filterSessions(options.sessions, options.query)
  const attentionEntries = notableAttentionEntries(options.activity)
  const sessionsByPath = new Map(options.sessions.map((session) => [session.path, session]))
  // Rank order is fixed before the query filter because fuzzysort re-sorts by
  // match score — attention keeps status-rank/recency order either way.
  const attentionRows = attentionEntries.map(
    (entry) => sessionsByPath.get(entry.sessionPath) ?? synthesizeAttentionRow(entry)
  )
  const rankByPath = new Map(attentionRows.map((row, index) => [row.path, index]))
  // Membership is query-independent (a non-matching session must not fall
  // back into pinned/recent); only visibility is filtered.
  const inAttention = (session: SessionListItem) => rankByPath.has(session.path)

  const attentionSessions = [...filterSessions(attentionRows, options.query)].sort(
    (a, b) => (rankByPath.get(a.path) ?? 0) - (rankByPath.get(b.path) ?? 0)
  )
  const pinnedSessions = filtered.filter(
    (session) => options.pinned.has(session.path) && !inAttention(session)
  )
  const recentSessions = filtered.filter(
    (session) => !options.pinned.has(session.path) && !inAttention(session)
  )

  const sections: SidebarSection[] = []
  if (attentionSessions.length > 0) {
    sections.push({
      key: 'attention',
      label: 'Needs attention',
      groups: [{ key: 'attention', label: 'Needs attention', sessions: attentionSessions }],
    })
  }
  if (pinnedSessions.length > 0) {
    sections.push({
      key: 'pinned',
      label: `Pinned (${pinnedSessions.length})`,
      groups: [{ key: 'pinned', label: 'Pinned', sessions: pinnedSessions }],
    })
  }
  if (recentSessions.length > 0) {
    sections.push({
      key: 'recent',
      label: 'Recent',
      groups: groupSessions(recentSessions, options.groupBy),
    })
  }
  return sections
}

/** Notable entries in display order (status rank, then recency), deduped by session. */
function notableAttentionEntries(activity: ActivityEntry[]): ActivityEntry[] {
  const sorted = activity
    .filter((entry) => NOTABLE_ACTIVITY_STATUSES.has(entry.status))
    .sort(
      (a, b) => ACTIVITY_STATUS_RANK[a.status] - ACTIVITY_STATUS_RANK[b.status] || b.since - a.since
    )
  const seen = new Set<string>()
  return sorted.filter((entry) => {
    if (seen.has(entry.sessionPath)) return false
    seen.add(entry.sessionPath)
    return true
  })
}

/**
 * Row for an attention entry whose session is absent from the workspace-scoped
 * list. `updatedAt` uses the status-change time so the row's relative time
 * reads sensibly; tokens/cost stay zero (unknown outside the index row).
 */
function synthesizeAttentionRow(entry: ActivityEntry): SessionListItem {
  const since = new Date(entry.since).toISOString()
  return {
    path: entry.sessionPath,
    id: `activity-${entry.conversationId}`,
    cwd: '',
    workspacePath: '',
    workspaceName: entry.workspaceLabel ?? '',
    title: entry.title,
    createdAt: since,
    updatedAt: since,
    messageCount: 0,
    firstMessage: '',
    parentSessionPath: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    entryCount: 0,
    branchCount: 0,
    lastModel: '',
    active: false,
  }
}

function filterSessions(sessions: SessionListItem[], query: string): SessionListItem[] {
  const q = query.trim()
  if (!q) return sessions
  return fuzzysort.go(q, sessions, { keys: ['title', 'cwd'], threshold: -10000 }).map((r) => r.obj)
}
