import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { usageIndexEntryType } from '../electron/session/sessionEntries'
import { runMigrations } from '../electron/session/sessionMigration'
import { getUsageSummary } from '../electron/session/sessionUsage'
import { usageAggregateSql, type UsageAggregateRow } from '../electron/session/sessionUsageSql'

/**
 * The usage aggregates group rows by model and count turns from `session_entries`.
 * A toolResult's nested usage is stored under its own `type` (see
 * `sessionUsage.ts`), so this pins that such a row contributes tokens but never
 * a turn.
 */

let db: SqliteDatabase

beforeEach(async () => {
  db = await openNodeSqliteDatabase(':memory:')
  await runMigrations(db)
  await db.run(
    'insert into workspaces (path, display_name, last_opened_at) values (?, ?, ?)',
    '/work',
    'work',
    null
  )
  await db.run(
    `insert into sessions (path, session_id, cwd, workspace_path, title, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
    '/sessions/a.jsonl',
    'sid-1',
    '/work',
    '/work',
    'a',
    '2026-01-01T00:00:00.000Z',
    '2026-01-01T00:00:00.000Z'
  )
})

afterEach(async () => {
  await db.close()
})

async function insertEntry(
  entryId: string,
  type: string,
  inputTokens: number,
  outputTokens: number,
  totalTokens: number,
  cost: number
): Promise<void> {
  await db.run(
    `insert into session_entries (
       session_path, entry_id, parent_id, type, timestamp,
       input_tokens, output_tokens, total_tokens, cost
     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    '/sessions/a.jsonl',
    entryId,
    null,
    type,
    '2026-01-01T00:00:01.000Z',
    inputTokens,
    outputTokens,
    totalTokens,
    cost
  )
}

describe('usage aggregates', () => {
  it('counts standalone usage but excludes system metadata from turns', async () => {
    const systemType = usageIndexEntryType({
      id: 'system',
      parentId: null,
      timestamp: '',
      type: 'message',
      message: { role: 'system' },
    })
    expect(systemType).toBe('system')
    expect(
      usageIndexEntryType({
        id: 'user',
        parentId: null,
        timestamp: '',
        type: 'message',
        message: { role: 'user' },
      })
    ).toBe('user')
    expect(
      usageIndexEntryType({
        id: 'tool',
        parentId: null,
        timestamp: '',
        type: 'message',
        message: { role: 'toolResult' },
      })
    ).toBe('tool_result')
    await insertEntry('system', systemType, 20, 0, 20, 0.1)
    await insertEntry('user', 'user', 15, 0, 15, 0.1)
    await insertEntry('tool', 'tool_result', 10, 0, 10, 0.1)
    await insertEntry('assistant', 'message', 10, 5, 15, 0.1)
    await insertEntry('warm', 'usage', 30, 0, 30, 0.2)
    const row = await db.get<UsageAggregateRow>(usageAggregateSql(null))
    expect(row?.turnCount).toBe(1)
    expect(row?.totalTokens).toBe(90)
    expect(row?.cost).toBeCloseTo(0.6)

    const summary = await getUsageSummary(db)
    expect(summary.lifetime.turnCount).toBe(1)
    expect(summary.lifetime.totalTokens).toBe(90)
    expect(summary.lifetime.cost).toBeCloseTo(0.6)
  })

  it('adds a toolResult usage row to the tokens without counting it as a turn', async () => {
    await insertEntry('assistant-1', 'message', 10, 5, 15, 0.1)
    await insertEntry('tool-1', 'tool_result', 30, 2, 37, 0.2)

    const row = await db.get<UsageAggregateRow>(usageAggregateSql(null))
    if (!row) throw new Error('Expected an aggregate row')

    expect(Number(row.turnCount)).toBe(1)
    expect(Number(row.inputTokens)).toBe(40)
    expect(Number(row.totalTokens)).toBe(47)
    expect(Number(row.cost)).toBeCloseTo(0.3)
  })
})
