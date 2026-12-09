import type { EntryRecord } from '@earendil-works/pi-durable'
import { z } from 'zod'
import type { TreeEntryNode } from '../../../src/lib/ipc'
import type { Placed } from './sessionTree'
import { extractTextContent } from './viewEntryProjection'

/** Pure node-shaping & usage extraction helpers for durable Session Map projection. */

const PREVIEW_LIMIT = 80

export const recordSchema = z.record(z.string(), z.unknown())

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

export function truncatePreview(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > PREVIEW_LIMIT ? `${oneLine.slice(0, PREVIEW_LIMIT - 1)}…` : oneLine
}

export function toIsoTimestamp(ms: number | null, fallback: string): string {
  if (ms === null || !Number.isFinite(ms)) return fallback
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString()
}

export function entryTimestampMs(
  entry: EntryRecord | undefined,
  fallbackIso: string
): number | null {
  if (entry) {
    const data = recordSchema.safeParse(entry.data)
    if (
      data.success &&
      typeof data.data.timestamp === 'number' &&
      Number.isFinite(data.data.timestamp)
    ) {
      return data.data.timestamp
    }
    const msg = recordSchema.safeParse(entry.model?.[0])
    if (
      msg.success &&
      typeof msg.data.timestamp === 'number' &&
      Number.isFinite(msg.data.timestamp)
    ) {
      return msg.data.timestamp
    }
  }
  const parsed = Date.parse(fallbackIso)
  return Number.isNaN(parsed) ? null : parsed
}

export function extractTrajectoryUsage(raw: unknown) {
  const parsed = usageSchema.safeParse(raw)
  if (!parsed.success) {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }
  }
  const u = parsed.data
  const input = Math.round(u.input ?? 0)
  const output = Math.round(u.output ?? 0)
  const cacheRead = Math.round(u.cacheRead ?? 0)
  const cacheWrite = Math.round(u.cacheWrite ?? 0)
  const total = Math.round(
    u.totalTokens !== undefined && u.totalTokens > 0
      ? u.totalTokens
      : input + output + cacheRead + cacheWrite
  )
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total,
    cost: typeof u.cost === 'number' ? u.cost : (u.cost?.total ?? 0),
  }
}

export function toTreeEntryNode(
  p: Placed,
  id: string,
  parentId: string | null,
  timestamp: string
): TreeEntryNode {
  if (p.item.type === 'session_info') {
    const name = typeof p.item.body.name === 'string' ? p.item.body.name : undefined
    return { id, parentId, type: 'session_info', timestamp, name, summary: name }
  }
  if (p.item.type === 'compaction') {
    const summary = typeof p.item.body.summary === 'string' ? p.item.body.summary : undefined
    const tokensBefore =
      typeof p.item.body.tokensBefore === 'number' ? p.item.body.tokensBefore : undefined
    return { id, parentId, type: 'compaction', timestamp, summary, tokensBefore }
  }
  if (p.item.role === 'bashExecution') {
    const msg = recordSchema.safeParse(p.item.body.message)
    const cmd = msg.success && typeof msg.data.command === 'string' ? msg.data.command : ''
    return {
      id,
      parentId,
      type: 'message',
      timestamp,
      role: 'assistant',
      contentPreview: truncatePreview(cmd ? `$ ${cmd}` : 'Shell command'),
    }
  }
  const msg = recordSchema.safeParse(p.item.body.message)
  const role = p.item.role === 'user' || p.item.role === 'assistant' ? p.item.role : undefined
  const contentPreview = msg.success ? truncatePreview(extractTextContent(msg.data.content)) : ''
  return { id, parentId, type: 'message', timestamp, role, contentPreview }
}
