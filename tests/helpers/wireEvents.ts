import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { EntryRecord } from '../../electron/pi/durable/types'
import type { WireEvent } from '../../electron/pi/durable/liveProjection'
import { sessionEventSchema } from '../../src/lib/ipc'

type EntryId = EntryRecord['id']
type ConversationId = EntryRecord['conversationId']

// SAFETY: a branded id is a number at runtime; the brand is compile-time only.
export const entryId = (n: number): EntryId => n as EntryId
// SAFETY: same reasoning as `entryId`.
export const conversationId = (n: number): ConversationId => n as ConversationId

export const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

export function assistant(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: text ? [{ type: 'text', text }] : [],
    api: 'faux',
    provider: 'faux',
    model: 'faux-1',
    usage,
    stopReason: 'stop',
    timestamp: 1_000,
  }
}

/** Every event must be one the renderer's own schema accepts; returns the failures. */
export function schemaFailures(events: readonly WireEvent[]): string[] {
  return events.flatMap((event) => {
    const parsed = sessionEventSchema.safeParse(event)
    return parsed.success
      ? []
      : [`${String(event.type)}: ${parsed.error.issues[0]?.message ?? '?'}`]
  })
}
