import { describe, expect, it, vi } from 'vitest'
import { deleteMissingSessions } from '../electron/session/sessionQueries'

interface RunCall {
  sql: string
  params: unknown[]
}

function createDb() {
  const calls: RunCall[] = []
  const db = {
    run: vi.fn(async (sql: string, ...params: unknown[]) => {
      calls.push({ sql, params })
    }),
  }
  return { db, calls }
}

function asDeleteDb(
  db: ReturnType<typeof createDb>['db']
): Parameters<typeof deleteMissingSessions>[0] {
  return db as unknown as Parameters<typeof deleteMissingSessions>[0]
}

describe('deleteMissingSessions', () => {
  it('limits stale cleanup to the refreshed workspace while preserving durable rows', async () => {
    const { db, calls } = createDb()

    await deleteMissingSessions(asDeleteDb(db), new Set(['/sessions/a.jsonl']), '/work/a')

    expect(calls[0]).toEqual({
      sql: 'delete from sessions where durable_conversation_id is null and path not in (?) and workspace_path = ?',
      params: ['/sessions/a.jsonl', '/work/a'],
    })
  })

  it('keeps global cleanup unscoped for full refreshes while preserving durable rows', async () => {
    const { db, calls } = createDb()

    await deleteMissingSessions(asDeleteDb(db), new Set(['/sessions/a.jsonl', '/sessions/b.jsonl']))

    expect(calls[0]).toEqual({
      sql: 'delete from sessions where durable_conversation_id is null and path not in (?,?)',
      params: ['/sessions/a.jsonl', '/sessions/b.jsonl'],
    })
  })

  it('removes only scoped workspace rows when the workspace has no sessions left', async () => {
    const { db, calls } = createDb()

    await deleteMissingSessions(asDeleteDb(db), new Set(), '/work/a')

    expect(calls[0]).toEqual({
      sql: 'delete from sessions where durable_conversation_id is null and workspace_path = ?',
      params: ['/work/a'],
    })
  })
})
