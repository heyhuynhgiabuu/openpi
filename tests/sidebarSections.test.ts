import { describe, expect, it } from 'vitest'
import { buildSidebarSections } from '../src/lib/sidebarSections'
import type { SessionListItem } from '../src/lib/ipc'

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

describe('buildSidebarSections', () => {
  it('splits pinned sessions from recent without duplicating them', () => {
    const a = session({ path: '/a.jsonl' })
    const b = session({ path: '/b.jsonl' })
    const sections = buildSidebarSections({
      sessions: [a, b],
      pinned: new Set(['/a.jsonl']),
      query: '',
      groupBy: 'workspace',
    })
    expect(sections.map((s) => s.key)).toEqual(['pinned', 'recent'])
    expect(sections[0]?.label).toBe('Pinned (1)')
    expect(sections[0]?.groups[0]?.sessions.map((s) => s.path)).toEqual(['/a.jsonl'])
    expect(sections[1]?.groups.flatMap((g) => g.sessions.map((s) => s.path))).toEqual(['/b.jsonl'])
  })

  it('omits the pinned section when nothing is pinned', () => {
    const sections = buildSidebarSections({
      sessions: [session()],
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
      pinned: new Set(['/keep.jsonl']),
      query: 'parser',
      groupBy: 'workspace',
    })
    expect(sections[0]?.key).toBe('pinned')
    const none = buildSidebarSections({
      sessions: [keep],
      pinned: new Set(),
      query: 'zzzz-nomatch',
      groupBy: 'workspace',
    })
    expect(none).toEqual([])
  })
})
