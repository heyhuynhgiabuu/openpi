/**
 * Pure model for the sessions sidebar: search, activity triage, pinning and
 * grouping. A session appears in exactly one section — attention wins over
 * pinned, and pinned wins over recent.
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
  const attentionOrder = buildAttentionOrder(options.activity)
  const inAttention = (session: SessionListItem) => attentionOrder.has(session.path)
  const orderOf = (session: SessionListItem) =>
    attentionOrder.get(session.path) ?? options.activity.length

  const attentionSessions = filtered.filter(inAttention).sort((a, b) => orderOf(a) - orderOf(b))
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

function buildAttentionOrder(activity: ActivityEntry[]): ReadonlyMap<string, number> {
  const sorted = activity
    .filter((entry) => NOTABLE_ACTIVITY_STATUSES.has(entry.status))
    .sort(
      (a, b) => ACTIVITY_STATUS_RANK[a.status] - ACTIVITY_STATUS_RANK[b.status] || b.since - a.since
    )
  const order = new Map<string, number>()
  sorted.forEach((entry, index) => {
    if (!order.has(entry.sessionPath)) order.set(entry.sessionPath, index)
  })
  return order
}

function filterSessions(sessions: SessionListItem[], query: string): SessionListItem[] {
  const q = query.trim()
  if (!q) return sessions
  return fuzzysort.go(q, sessions, { keys: ['title', 'cwd'], threshold: -10000 }).map((r) => r.obj)
}
