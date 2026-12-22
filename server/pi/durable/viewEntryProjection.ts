import type { EntryRecord } from '@earendil-works/pi-durable'
import {
  AssistantEntry,
  CompactionEntry,
  ToolResultEntry,
  UserEntry,
} from '@earendil-works/pi-durable'
import { z } from 'zod'
import type {
  OpenPiBashEntry,
  OpenPiConversationEntry,
  OpenPiEntryUsage,
} from '../../../src/lib/ipc/conversationView'
import { BASH_KIND } from './bash'
import { ORCHESTRATOR_REVIEW_ENTRY_KIND } from './orchestratorDoc'
import { unwrapSummary } from './text'

/**
 * Pure projection of pi-durable `EntryRecord`s into OpenPi-owned `OpenPiConversationEntry`s.
 * Zero `electron` or legacy SDK imports.
 */

const recordSchema = z.record(z.string(), z.unknown())
const usageSchema = z
  .object({
    input: z.number().optional(),
    output: z.number().optional(),
    cacheRead: z.number().optional(),
    cacheWrite: z.number().optional(),
    totalTokens: z.number().optional(),
    cost: z
      .union([z.number(), z.object({ total: z.number().optional() }).passthrough()])
      .optional(),
  })
  .passthrough()

const bashDataSchema = z
  .object({
    command: z.string(),
    output: z.string().default(''),
    exitCode: z.number().optional(),
    cancelled: z.boolean().optional(),
    truncated: z.boolean().optional(),
    timestamp: z.number().optional(),
  })
  .passthrough()

function extractUsage(raw: unknown): OpenPiEntryUsage | undefined {
  const parsed = usageSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const u = parsed.data
  const cost = typeof u.cost === 'number' ? u.cost : u.cost?.total
  const result: OpenPiEntryUsage = {}
  if (u.input !== undefined) result.input = u.input
  if (u.output !== undefined) result.output = u.output
  if (u.cacheRead !== undefined) result.cacheRead = u.cacheRead
  if (u.cacheWrite !== undefined) result.cacheWrite = u.cacheWrite
  if (u.totalTokens !== undefined) result.totalTokens = u.totalTokens
  if (cost !== undefined) result.cost = cost
  return Object.keys(result).length > 0 ? result : undefined
}

export function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const rec = recordSchema.safeParse(block)
    if (rec.success && rec.data.type === 'text' && typeof rec.data.text === 'string') {
      parts.push(rec.data.text)
    }
  }
  return parts.join('\n')
}

export function projectEntryRecord(record: EntryRecord): OpenPiConversationEntry | null {
  const id = Number(record.id)
  const msg = recordSchema.safeParse(record.model?.[0])
  const msgData = msg.success ? msg.data : undefined
  const timestamp = typeof msgData?.timestamp === 'number' ? msgData.timestamp : 0

  if (record.kind === BASH_KIND) {
    const parsed = bashDataSchema.safeParse(record.data)
    if (!parsed.success) return null
    const bash: OpenPiBashEntry = {
      command: parsed.data.command,
      output: parsed.data.output,
    }
    if (parsed.data.exitCode !== undefined) bash.exitCode = parsed.data.exitCode
    if (parsed.data.cancelled !== undefined) bash.cancelled = parsed.data.cancelled
    if (parsed.data.truncated !== undefined) bash.truncated = parsed.data.truncated
    return {
      id,
      kind: record.kind,
      timestamp: parsed.data.timestamp ?? timestamp,
      role: 'bash',
      content: parsed.data.output,
      bash,
    }
  }

  if (CompactionEntry.is(record)) {
    const summary = unwrapSummary(extractTextContent(msgData?.content))
    return {
      id,
      kind: record.kind,
      timestamp,
      role: 'compaction',
      content: summary,
      compactionSummary: summary,
    }
  }

  if (record.kind === ORCHESTRATOR_REVIEW_ENTRY_KIND) {
    const entry: OpenPiConversationEntry = {
      id,
      kind: record.kind,
      timestamp,
      role: 'custom',
      content: msgData?.content ?? '',
    }
    if (record.data !== undefined) entry.details = record.data
    return entry
  }

  if (UserEntry.is(record) || msgData?.role === 'user') {
    return {
      id,
      kind: record.kind,
      timestamp,
      role: 'user',
      content: msgData?.content ?? '',
    }
  }

  if (AssistantEntry.is(record)) {
    const entry: OpenPiConversationEntry = {
      id,
      kind: record.kind,
      timestamp,
      role: 'assistant',
      content: msgData?.content ?? [],
    }
    if (typeof msgData?.stopReason === 'string') entry.stopReason = msgData.stopReason
    if (typeof msgData?.errorMessage === 'string') entry.errorMessage = msgData.errorMessage
    if (typeof msgData?.model === 'string') entry.model = msgData.model
    if (typeof msgData?.provider === 'string') entry.provider = msgData.provider
    const usage = extractUsage(msgData?.usage)
    if (usage) entry.usage = usage
    return entry
  }

  if (ToolResultEntry.is(record)) {
    const entry: OpenPiConversationEntry = {
      id,
      kind: record.kind,
      timestamp,
      role: 'toolResult',
      content: msgData?.content ?? [],
    }
    if (typeof msgData?.toolCallId === 'string') entry.toolCallId = msgData.toolCallId
    if (typeof msgData?.toolName === 'string') entry.toolName = msgData.toolName
    if (typeof msgData?.isError === 'boolean') entry.isError = msgData.isError
    if (msgData?.details !== undefined) entry.details = msgData.details
    const usage = extractUsage(msgData?.usage)
    if (usage) entry.usage = usage
    return entry
  }

  if (record.kind === 'openpi.subagent.settled') {
    const data: Record<string, unknown> =
      record.data !== null && typeof record.data === 'object' && !Array.isArray(record.data)
        ? (record.data as Record<string, unknown>)
        : {}
    const name = typeof data.name === 'string' ? data.name : 'subagent'
    const status = typeof data.status === 'string' ? data.status : 'done'
    const preview = typeof data.answerPreview === 'string' ? data.answerPreview : ''
    const reason = typeof data.reason === 'string' ? data.reason : ''
    const fallbackText =
      status === 'done'
        ? `[Background subagent "${name}" completed]${preview ? `\n\n${preview}` : ''}`
        : `[Background subagent "${name}" ended without an answer${reason ? ` (${reason})` : ''}]`
    return {
      id,
      kind: record.kind,
      timestamp,
      role: 'custom',
      content: msgData?.content ?? fallbackText,
      details: record.data,
    }
  }

  if (!msgData) return null
  if (record.kind === 'pi.system') return null
  const custom: OpenPiConversationEntry = {
    id,
    kind: record.kind,
    timestamp,
    role: msgData.role === 'system' ? 'system' : 'custom',
    content: msgData.content ?? '',
  }
  if (record.data !== undefined) custom.details = record.data
  return custom
}
