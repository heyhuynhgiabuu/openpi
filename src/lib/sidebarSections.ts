/**
 * Pure model for the sessions sidebar: search, pinning and grouping.
 * A session appears in exactly one section — Pinned wins over Recent.
 */
import fuzzysort from 'fuzzysort'
import type { SessionListItem } from './ipc'
import type { GroupMode, SessionGroup } from '../types/session'
import { groupSessions } from './sessionView'

export interface SidebarModelOptions {
  sessions: SessionListItem[]
  pinned: ReadonlySet<string>
  query: string
  groupBy: GroupMode
}

export interface SidebarSection {
  key: 'pinned' | 'recent'
  label: string
  groups: SessionGroup[]
}

export function buildSidebarSections(options: SidebarModelOptions): SidebarSection[] {
  const filtered = filterSessions(options.sessions, options.query)
  const pinnedSessions = filtered.filter((session) => options.pinned.has(session.path))
  const recentSessions = filtered.filter((session) => !options.pinned.has(session.path))

  const sections: SidebarSection[] = []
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

function filterSessions(sessions: SessionListItem[], query: string): SessionListItem[] {
  const q = query.trim()
  if (!q) return sessions
  return fuzzysort.go(q, sessions, { keys: ['title', 'cwd'], threshold: -10000 }).map((r) => r.obj)
}
