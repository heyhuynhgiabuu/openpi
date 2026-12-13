import { describe, expect, it } from 'vitest'
import { buildSidebarSections } from '../src/lib/sidebarSections'
import type { ActivityEntry, SessionListItem } from '../src/lib/ipc'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

let seq = 0
function session(partial: Partial<SessionListItem> = {}): SessionListItem {
  seq += 1
  return {
    path: `/s/${seq}.jsonl`,
    id: `id${seq}`,
    cwd: '/ws/a',
    workspacePath: '/ws/a',
    workspaceName: 'a',
    title: `Session ${seq}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    messageCount: 1,
    firstMessage: '',
    parentSessionPath: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    entryCount: 1,
    branchCount: 0,
    lastModel: '',
    active: false,
    ...partial,
  }
}

let activitySeq = 0
function activity(
  sessionPath: string,
  status: ActivityEntry['status'],
  since = 0,
  extra: Partial<ActivityEntry> = {}
): ActivityEntry {
  activitySeq += 1
  return {
    sessionPath,
    conversationId: activitySeq,
    title: sessionPath,
    status,
    since,
    ...extra,
  }
}

const paths = (section: { groups: { sessions: SessionListItem[] }[] } | undefined) =>
  section?.groups.flatMap((group) => group.sessions.map((session) => session.path))

describe('buildSidebarSections', () => {
  it('splits pinned sessions from recent without duplicating them', () => {
    const a = session({ path: '/a.jsonl' })
    const b = session({ path: '/b.jsonl' })
    const sections = buildSidebarSections({
      sessions: [a, b],
      activity: [],
      pinned: new Set(['/a.jsonl']),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['pinned', 'recent'])
    expect(sections[0]?.label).toBe('Pinned')
    expect(sections[0]?.count).toBe(1)
    expect(paths(sections[0])).toEqual(['/a.jsonl'])
    expect(paths(sections[1])).toEqual(['/b.jsonl'])
  })

  it('omits the pinned section when nothing is pinned', () => {
    const sections = buildSidebarSections({
      sessions: [session()],
      activity: [],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['recent'])
  })

  it('puts notable activity in Needs attention sorted by status rank', () => {
    const unreviewed = session({ path: '/unreviewed.jsonl' })
    const needsInput = session({ path: '/needs-input.jsonl' })
    const error = session({ path: '/error.jsonl' })
    const sections = buildSidebarSections({
      sessions: [unreviewed, needsInput, error],
      activity: [
        activity('/unreviewed.jsonl', 'unreviewed', 300),
        activity('/error.jsonl', 'error', 100),
        activity('/needs-input.jsonl', 'needs_input', 200),
      ],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections[0]?.key).toBe('attention')
    expect(sections[0]?.label).toBe('Needs attention')
    expect(paths(sections[0])).toEqual(['/needs-input.jsonl', '/error.jsonl', '/unreviewed.jsonl'])
  })

  it('sorts same-rank attention rows by recency', () => {
    const older = session({ path: '/older.jsonl' })
    const newer = session({ path: '/newer.jsonl' })
    const sections = buildSidebarSections({
      sessions: [older, newer],
      activity: [activity('/older.jsonl', 'error', 100), activity('/newer.jsonl', 'error', 200)],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    expect(paths(sections[0])).toEqual(['/newer.jsonl', '/older.jsonl'])
  })

  it('gives attention priority over pinned and recent without duplicates', () => {
    const attention = session({ path: '/attention.jsonl' })
    const pinned = session({ path: '/pinned.jsonl' })
    const recent = session({ path: '/recent.jsonl' })
    const sections = buildSidebarSections({
      sessions: [attention, pinned, recent],
      activity: [activity('/attention.jsonl', 'unreviewed')],
      pinned: new Set(['/attention.jsonl', '/pinned.jsonl']),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['attention', 'pinned', 'recent'])
    expect(paths(sections[0])).toEqual(['/attention.jsonl'])
    expect(paths(sections[1])).toEqual(['/pinned.jsonl'])
    expect(paths(sections[2])).toEqual(['/recent.jsonl'])
    const all = sections.flatMap((section) => paths(section) ?? [])
    expect(new Set(all).size).toBe(all.length)
  })

  it('does not create Needs attention for running, compacting or idle activity', () => {
    const sections = buildSidebarSections({
      sessions: [session({ path: '/running.jsonl' })],
      activity: [activity('/running.jsonl', 'running')],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['recent'])
  })

  it('groups recent sessions by workspace in workspace mode', () => {
    const a = session({ workspacePath: '/ws/a', workspaceName: 'alpha' })
    const b = session({ workspacePath: '/ws/b', workspaceName: 'beta' })
    const sections = buildSidebarSections({
      sessions: [a, b],
      activity: [],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    const labels = sections[0]?.groups.map((g) => g.label)
    expect(labels).toEqual(['alpha', 'beta'])
  })

  it('groups recent sessions by time buckets in time mode', () => {
    const today = session({ updatedAt: new Date().toISOString() })
    const old = session({ updatedAt: '2020-01-01T00:00:00Z' })
    const sections = buildSidebarSections({
      sessions: [today, old],
      activity: [],
      pinned: new Set(),
      query: '',
      groupBy: 'time',
    })
    const labels = sections[0]?.groups.map((g) => g.label)
    expect(labels).toContain('Today')
    expect(labels).toContain('Older')
  })

  it('filters on title via fuzzysort and still honours pinning', () => {
    const keep = session({ path: '/keep.jsonl', title: 'refactor parser' })
    session({ title: 'unrelated work' })
    const sections = buildSidebarSections({
      sessions: [keep],
      activity: [],
      pinned: new Set(['/keep.jsonl']),
      query: 'parser',
      groupBy: 'workspace',
    })
    expect(sections[0]?.key).toBe('pinned')
    const none = buildSidebarSections({
      sessions: [keep],
      activity: [],
      pinned: new Set(),
      query: 'zzzz-nomatch',
      groupBy: 'workspace',
    })
    expect(none).toEqual([])
  })

  it('surfaces a cross-workspace attention entry with its real workspace path and target-qualified label', () => {
    const listed = session({ path: 'durable://1', title: 'local thread' })
    const remotePath = formatRemoteWorkspaceKey('opaque-target-id', '/srv/app')
    const sections = buildSidebarSections({
      sessions: [listed],
      activity: [
        activity('durable://9', 'error', 100, {
          title: 'foreign thread',
          workspacePath: remotePath,
        }),
      ],
      workspaces: [
        { path: remotePath, displayName: 'prod-box:app', lastOpenedAt: null, sessionCount: 1 },
      ],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections[0]?.key).toBe('attention')
    const rows = sections[0]?.groups[0]?.sessions ?? []
    expect(rows.map((row) => row.path)).toEqual(['durable://9'])
    // The row path is the entry's session path, so selecting it opens that
    // session through the same openExistingSession path as listed rows.
    expect(rows[0]?.title).toBe('foreign thread')
    expect(rows[0]?.workspacePath).toBe(remotePath)
    expect(rows[0]?.workspaceName).toBe('prod-box:app')
    expect(paths(sections.find((s) => s.key === 'recent'))).toEqual(['durable://1'])
  })

  it('merges attention entries with the listed session row when present', () => {
    const listed = session({ path: 'durable://2', title: 'real title', cost: 1.5 })
    const sections = buildSidebarSections({
      sessions: [listed],
      activity: [activity('durable://2', 'needs_input', 100, { title: 'stale entry title' })],
      pinned: new Set(),
      query: '',
      groupBy: 'workspace',
    })
    const rows = sections[0]?.groups[0]?.sessions ?? []
    expect(rows).toHaveLength(1)
    expect(rows[0]?.title).toBe('real title')
    expect(rows[0]?.cost).toBe(1.5)
  })

  it('dedupes repeated attention entries for one session and keeps pinned exclusion', () => {
    const pinned = session({ path: '/pinned.jsonl' })
    const sections = buildSidebarSections({
      sessions: [pinned],
      activity: [
        activity('durable://9', 'error', 100),
        activity('durable://9', 'unreviewed', 200),
        activity('/pinned.jsonl', 'error', 50),
      ],
      pinned: new Set(['/pinned.jsonl', 'durable://9']),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['attention'])
    // needs_input/error outrank unreviewed; one row per session, no pinned echo.
    expect(paths(sections[0])).toEqual(['durable://9', '/pinned.jsonl'])
    const all = sections.flatMap((section) => paths(section) ?? [])
    expect(new Set(all).size).toBe(all.length)
  })

  it('filters attention rows by the search query like other rows', () => {
    const listed = session({ path: '/listed.jsonl', title: 'refactor parser' })
    const sections = buildSidebarSections({
      sessions: [listed],
      activity: [
        activity('/listed.jsonl', 'error', 100),
        activity('durable://9', 'needs_input', 200, { title: 'unrelated foreign' }),
      ],
      pinned: new Set(),
      query: 'parser',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['attention'])
    expect(paths(sections[0])).toEqual(['/listed.jsonl'])
    // A non-matching attention session stays out of pinned/recent too —
    // attention membership is query-independent, only visibility is filtered.
    const none = buildSidebarSections({
      sessions: [listed],
      activity: [activity('/listed.jsonl', 'error', 100)],
      pinned: new Set(),
      query: 'zzzz-nomatch',
      groupBy: 'workspace',
    })
    expect(none).toEqual([])
  })
})
