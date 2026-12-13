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
    workspaceName: 'alpha',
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

const paths = (sections: ReturnType<typeof buildSidebarSections>) =>
  sections.flatMap((s) => s.groups.flatMap((g) => g.sessions.map((x) => x.path)))

describe('buildSidebarSections sortBy', () => {
  const sessions = () => [
    session({
      path: '/a.jsonl',
      updatedAt: '2026-03-01T00:00:00Z',
      createdAt: '2026-01-10T00:00:00Z',
    }),
    session({
      path: '/b.jsonl',
      updatedAt: '2026-01-01T00:00:00Z',
      createdAt: '2026-03-10T00:00:00Z',
    }),
  ]

  it("sorts Recent rows by updatedAt under 'updated' and createdAt under 'created'", () => {
    const base = { activity: [], pinned: new Set<string>(), query: '', groupBy: 'time' as const }
    expect(paths(buildSidebarSections({ sessions: sessions(), ...base }))).toEqual([
      '/a.jsonl',
      '/b.jsonl',
    ])
    expect(
      paths(buildSidebarSections({ sessions: sessions(), ...base, sortBy: 'created' }))
    ).toEqual(['/b.jsonl', '/a.jsonl'])
  })

  it('applies the same sort to the Pinned section', () => {
    const [a, b] = sessions()
    const sections = buildSidebarSections({
      sessions: [a, b],
      activity: [],
      pinned: new Set(['/a.jsonl', '/b.jsonl']),
      query: '',
      groupBy: 'workspace',
      sortBy: 'created',
    })
    expect(paths(sections)).toEqual(['/b.jsonl', '/a.jsonl'])
  })

  it('keeps fuzzysort ranking while a query is active', () => {
    const a = session({
      path: '/a.jsonl',
      title: 'zzz',
      createdAt: '2026-01-10T00:00:00Z',
    })
    const b = session({
      path: '/b.jsonl',
      title: 'zzz extra words',
      createdAt: '2026-03-10T00:00:00Z',
    })
    const sections = buildSidebarSections({
      sessions: [a, b],
      activity: [],
      pinned: new Set<string>(),
      query: 'zzz',
      groupBy: 'workspace',
      sortBy: 'created',
    })
    // The exact 'zzz' title scores highest — fuzzy rank beats created order.
    expect(paths(sections)).toEqual(['/a.jsonl', '/b.jsonl'])
  })
})
