import { AssistantEntry, UserEntry } from '@earendil-works/pi-durable'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { z } from 'zod'
import {
  computeCacheHitRate,
  countTurnsAndTools,
  summarizeSystemContext,
  type TurnToolMetrics,
} from './statsMetrics'
import { isSummaryWrapped, messageText } from './text'

/**
 * Phase 8.3i: the numbers behind `get_stats` / `get_session_info` / `copy_last_assistant_text`,
 * computed from what pi-durable already records (its usage ledger and the transcript), so there is
 * no second counter to drift out of sync.
 */

export interface DurableStats {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  /** Model-visible messages, the SDK path's `messageCount`. */
  messageCount: number
  lastAssistantText: string | null
  /** Tokens the last model response saw; `null` until there has been one. */
  contextTokens: number | null
  /** The latest non-empty name recorded with `setSessionName`, or `null`. */
  sessionName: string | null
  /** Text of the first real user message in the context (not a compaction summary), or `null`. */
  firstUserText: string | null
  /** Prompt cache hit rate (`cacheRead / (input + cacheRead)`), or `null` before billed input. */
  cacheHitRate?: number | null
  /** Lifetime assistant turns across compactions. */
  turns?: number
  /** Lifetime tool call blocks emitted by assistant turns. */
  toolCalls?: number
  /** Average tool calls per assistant turn (`null` when `turns === 0`). */
  toolCallsPerTurn?: number | null
  /** Cumulative input + output tokens spent across owned subagent conversations. */
  subagentTokens?: number
  /** Cumulative cost spent across owned subagent conversations. */
  subagentCost?: number
  /** Count of owned subagent conversations aggregated into this session. */
  subagentCount?: number
  /** Total characters across active system prompt sections (`null` before first `SystemEntry`). */
  systemPromptChars?: number | null
  /** Per-section character counts from active replayed `SystemEntry` messages. */
  systemSections?: Record<string, number>
  /** Number of active declared tools from replayed `SystemEntry` messages. */
  declaredToolCount?: number | null
}

export interface SubagentUsageTotals {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  count: number
}

export interface ComputeStatsExtra {
  lifetimeEntries?: readonly EntryRecord[]
  lifetimeMetrics?: TurnToolMetrics
  subagentLedgers?: readonly unknown[]
}

/** The part of pi-ai's `Usage` we sum; unknown or missing counters count as zero. */
const usageSchema = z
  .object({
    input: z.number().default(0),
    output: z.number().default(0),
    cacheRead: z.number().default(0),
    cacheWrite: z.number().default(0),
    cost: z
      .object({ total: z.number().default(0) })
      .partial()
      .default({}),
  })
  .passthrough()

/** The counters behind a response's context fill; missing ones count as zero. */
const contextUsageSchema = z.object({
  input: z.number().default(0),
  output: z.number().default(0),
  cacheRead: z.number().default(0),
  cacheWrite: z.number().default(0),
  totalTokens: z.number().default(0),
})

const usageBucketsSchema = z.object({
  models: z.record(z.string(), z.unknown()).default({}),
  tools: z.record(z.string(), z.unknown()).default({}),
})

interface Totals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

/** Sum the ledger's model and tool buckets; a bucket that does not parse contributes nothing. */
export function sumUsageLedger(ledger: unknown): Totals {
  const totals: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }
  const buckets = usageBucketsSchema.safeParse(ledger)
  if (!buckets.success) return totals
  for (const raw of [...Object.values(buckets.data.models), ...Object.values(buckets.data.tools)]) {
    const usage = usageSchema.safeParse(raw)
    if (!usage.success) continue
    totals.input += usage.data.input
    totals.output += usage.data.output
    totals.cacheRead += usage.data.cacheRead
    totals.cacheWrite += usage.data.cacheWrite
    totals.cost += usage.data.cost.total ?? 0
  }
  return totals
}

function sumSubagentLedgers(ledgers: readonly unknown[] | undefined): SubagentUsageTotals {
  const out: SubagentUsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    count: ledgers?.length ?? 0,
  }
  if (!ledgers?.length) return out
  for (const ledger of ledgers) {
    const part = sumUsageLedger(ledger)
    out.inputTokens += part.input
    out.outputTokens += part.output
    out.cacheReadTokens += part.cacheRead
    out.cacheWriteTokens += part.cacheWrite
    out.cost += part.cost
  }
  return out
}

/** Total tokens the last assistant response consumed, which is what fills the context window. */
function lastContextTokens(entries: readonly EntryRecord[]): number | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (!entry || !AssistantEntry.is(entry)) continue
    const message = entry.model?.[0]
    if (message?.role !== 'assistant') continue
    // A reply stored without a usable usage (imported before importUsage.ts): the fill is unknown.
    const parsed = contextUsageSchema.safeParse(message.usage)
    if (!parsed.success) return null
    const usage = parsed.data
    const total =
      usage.totalTokens > 0
        ? usage.totalTokens
        : usage.input + usage.output + usage.cacheRead + usage.cacheWrite
    return total > 0 ? total : null
  }
  return null
}

function lastAssistantText(entries: readonly EntryRecord[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (!entry || !AssistantEntry.is(entry)) continue
    const text = messageText(entry.model?.[0])
    if (text !== undefined && text !== '') return text
  }
  return null
}

function firstUserText(entries: readonly EntryRecord[]): string | null {
  for (const entry of entries) {
    if (!UserEntry.is(entry)) continue
    const text = messageText(entry.model?.[0])?.trim()
    if (text && !isSummaryWrapped(text)) return text
  }
  return null
}

/** Entry kind of a session-name write; the exporter turns it into a JSONL v3 `session_info` line. */
export const SESSION_NAME_KIND = 'openpi.session_name'

const sessionNameData = z.object({ name: z.string() })

/** The name carried by a session-name entry, trimmed; `undefined` for any other entry or an empty name. */
export function sessionNameOf(entry: EntryRecord): string | undefined {
  if (entry.kind !== SESSION_NAME_KIND) return undefined
  const data = sessionNameData.safeParse(entry.data)
  const name = data.success ? data.data.name.trim() : ''
  return name === '' ? undefined : name
}

function latestSessionName(entries: readonly EntryRecord[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    const name = entry ? sessionNameOf(entry) : undefined
    if (name !== undefined) return name
  }
  return null
}

export function computeStats(
  ledger: unknown,
  entries: readonly EntryRecord[],
  messageCount: number,
  extra?: ComputeStatsExtra
): DurableStats {
  const root = sumUsageLedger(ledger)
  const sub = sumSubagentLedgers(extra?.subagentLedgers)
  const inputTokens = root.input + sub.inputTokens
  const outputTokens = root.output + sub.outputTokens
  const cacheReadTokens = root.cacheRead + sub.cacheReadTokens
  const cacheWriteTokens = root.cacheWrite + sub.cacheWriteTokens
  const cost = root.cost + sub.cost
  const turnMetrics =
    extra?.lifetimeMetrics ?? countTurnsAndTools(extra?.lifetimeEntries ?? entries)
  const systemSummary = summarizeSystemContext(entries)
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cost,
    messageCount,
    lastAssistantText: lastAssistantText(entries),
    contextTokens: lastContextTokens(entries),
    sessionName: latestSessionName(entries),
    firstUserText: firstUserText(entries),
    cacheHitRate: computeCacheHitRate(inputTokens, cacheReadTokens),
    turns: turnMetrics.turns,
    toolCalls: turnMetrics.toolCalls,
    toolCallsPerTurn: turnMetrics.toolCallsPerTurn,
    subagentTokens: sub.inputTokens + sub.outputTokens,
    subagentCost: sub.cost,
    subagentCount: sub.count,
    systemPromptChars: systemSummary.systemPromptChars,
    systemSections: systemSummary.systemSections,
    declaredToolCount: systemSummary.declaredToolCount,
  }
}
