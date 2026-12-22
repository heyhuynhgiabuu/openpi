/**
 * Database readers for the usage indexer: lifetime/model/daily aggregates.
 * Every function is a thin, read-only query over the shared SQL builders.
 */

import type { SqliteDatabase, SqliteValue } from '@earendil-works/chord/sqlite'
import type { UsageDay, UsageDayModel, UsageModelBucket, UsageTotals } from '../../src/lib/ipc'
import { resolveTokenRates } from '../services/modelPricing'
import {
  bindWorkspace,
  bindWorkspaceWithDate,
  SQL_SESSION_COUNT,
  SQL_TOTAL_FROM_PARTS,
  SQL_TURN_COUNT,
  usageAggregateSql,
  usageDailySql,
  usageDateSql,
  usageWhereSql,
  type UsageAggregateRow,
  type UsageDayRow,
} from './sessionUsageSql'

const EMPTY_AGGREGATE_ROW: UsageAggregateRow = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  durationMs: 0,
  cost: 0,
  turnCount: 0,
  sessionCount: 0,
  longestTaskMs: null,
}

export async function readLifetimeUsage(
  db: SqliteDatabase,
  workspacePath: string | null
): Promise<UsageAggregateRow> {
  const row = await db.get<UsageAggregateRow>(
    usageAggregateSql(workspacePath),
    ...bindWorkspace(workspacePath)
  )
  return row ?? EMPTY_AGGREGATE_ROW
}

export async function readModelUsage(
  db: SqliteDatabase,
  workspacePath: string | null,
  fromDate: string
): Promise<UsageModelBucket[]> {
  const rows = await db.all<UsageAggregateRow & { model: string; provider: string }>(
    `select
       case when e.model is not null and e.model <> '' then e.model else 'unknown' end as model,
       case when e.provider is not null and e.provider <> '' then e.provider else '' end as provider,
       coalesce(sum(e.input_tokens), 0) as inputTokens,
       coalesce(sum(e.output_tokens), 0) as outputTokens,
       coalesce(sum(e.cache_read_tokens), 0) as cacheReadTokens,
       coalesce(sum(e.cache_write_tokens), 0) as cacheWriteTokens,
       ${SQL_TOTAL_FROM_PARTS} as totalTokens,
       coalesce(sum(e.duration_ms), 0) as durationMs,
       coalesce(sum(e.cost), 0) as cost,
       ${SQL_TURN_COUNT},
       ${SQL_SESSION_COUNT}
     from session_entries e
     join sessions s on s.path = e.session_path
     ${usageWhereSql(workspacePath)}
       and (${usageDateSql()}) >= ?
     group by model, provider
     order by totalTokens desc, model asc`,
    ...bindWorkspaceWithDate(workspacePath, fromDate)
  )

  return rows.map((row) => ({
    model: row.model,
    provider: row.provider || undefined,
    rates: resolveTokenRates(row.model, row.provider || undefined),
    ...rowToTotals(row),
  }))
}

export async function readModelUsageBetween(
  db: SqliteDatabase,
  workspacePath: string | null,
  fromDate: string,
  toDate: string
): Promise<UsageModelBucket[]> {
  const params: SqliteValue[] = workspacePath
    ? [workspacePath, fromDate, toDate]
    : [fromDate, toDate]
  const rows = await db.all<UsageAggregateRow & { model: string; provider: string }>(
    `select
       case when e.model is not null and e.model <> '' then e.model else 'unknown' end as model,
       case when e.provider is not null and e.provider <> '' then e.provider else '' end as provider,
       ${SQL_TOTAL_FROM_PARTS} as totalTokens,
       coalesce(sum(e.input_tokens), 0) as inputTokens,
       coalesce(sum(e.output_tokens), 0) as outputTokens,
       coalesce(sum(e.cache_read_tokens), 0) as cacheReadTokens,
       coalesce(sum(e.cache_write_tokens), 0) as cacheWriteTokens,
       coalesce(sum(e.duration_ms), 0) as durationMs,
       coalesce(sum(e.cost), 0) as cost,
       ${SQL_TURN_COUNT},
       ${SQL_SESSION_COUNT}
     from session_entries e
     join sessions s on s.path = e.session_path
     ${usageWhereSql(workspacePath)}
       and (${usageDateSql()}) >= ?
       and (${usageDateSql()}) <= ?
     group by model, provider
     order by totalTokens desc, model asc`,
    ...params
  )

  return rows.map((row) => ({
    model: row.model,
    provider: row.provider || undefined,
    rates: resolveTokenRates(row.model, row.provider || undefined),
    ...rowToTotals(row),
  }))
}

export async function readDailyModelUsage(
  db: SqliteDatabase,
  workspacePath: string | null,
  fromDate: string
): Promise<UsageDayModel[]> {
  const rows = await db.all<UsageDayRow & { model: string; provider: string }>(
    `select
       ${usageDateSql()} as date,
       case when e.model is not null and e.model <> '' then e.model else 'unknown' end as model,
       case when e.provider is not null and e.provider <> '' then e.provider else '' end as provider,
       coalesce(sum(e.input_tokens), 0) as inputTokens,
       coalesce(sum(e.output_tokens), 0) as outputTokens,
       coalesce(sum(e.cache_read_tokens), 0) as cacheReadTokens,
       coalesce(sum(e.cache_write_tokens), 0) as cacheWriteTokens,
       ${SQL_TOTAL_FROM_PARTS} as totalTokens,
       coalesce(sum(e.duration_ms), 0) as durationMs,
       coalesce(sum(e.cost), 0) as cost,
       ${SQL_TURN_COUNT},
       ${SQL_SESSION_COUNT}
     from session_entries e
     join sessions s on s.path = e.session_path
     ${usageWhereSql(workspacePath)}
       and (${usageDateSql()}) >= ?
     group by date, model, provider
     order by date asc, totalTokens desc`,
    ...bindWorkspaceWithDate(workspacePath, fromDate)
  )

  return rows.map((row) => ({
    date: row.date,
    model: row.model,
    provider: row.provider || undefined,
    ...rowToTotals(row),
  }))
}

export async function readDailyUsage(
  db: SqliteDatabase,
  workspacePath: string | null
): Promise<UsageDay[]> {
  const rows = await db.all<UsageDayRow>(
    usageDailySql(workspacePath),
    ...bindWorkspace(workspacePath)
  )
  return rows.map((row) => ({ date: row.date, ...rowToTotals(row) }))
}

export async function readLongestTaskMs(
  db: SqliteDatabase,
  workspacePath: string | null
): Promise<number | null> {
  const row = await db.get<{ longestTaskMs: number | null }>(
    `select max(e.duration_ms) as longestTaskMs
     from session_entries e
     join sessions s on s.path = e.session_path
     ${usageWhereSql(workspacePath)}`,
    ...bindWorkspace(workspacePath)
  )
  return row?.longestTaskMs && row.longestTaskMs > 0 ? Number(row.longestTaskMs) : null
}

export function rowToTotals(row: UsageAggregateRow): UsageTotals {
  const inputTokens = Number(row.inputTokens ?? 0)
  const outputTokens = Number(row.outputTokens ?? 0)
  const cacheReadTokens = Number(row.cacheReadTokens ?? 0)
  const cacheWriteTokens = Number(row.cacheWriteTokens ?? 0)
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: Number(row.totalTokens ?? 0),
    durationMs: Number(row.durationMs ?? 0),
    cost: Number(row.cost ?? 0),
    turnCount: Number(row.turnCount ?? 0),
    sessionCount: Number(row.sessionCount ?? 0),
    cacheHitRate: cacheHitRate(inputTokens, cacheReadTokens),
  }
}

export function cacheHitRate(inputTokens: number, cacheReadTokens: number): number | null {
  const billed = inputTokens + cacheReadTokens
  if (billed <= 0) return null
  return cacheReadTokens / billed
}
