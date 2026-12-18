import type { AssistantMessage } from '@earendil-works/pi-ai'
import { CompactionEntry, InboxDoc, LiveDoc } from '@earendil-works/pi-durable'
import { z } from 'zod'
import { ORCHESTRATOR_REVIEW_ENTRY_KIND } from './orchestratorDoc'

const toolSlotSchema = z.object({
  callId: z.string(),
  name: z.string(),
  status: z.enum(['pending', 'running', 'sleeping', 'waiting', 'done']),
  output: z.string().optional(),
  details: z.unknown().optional(),
  entry: z.number().optional(),
})

const nestedToolSlotSchema = z.object({
  callId: z.string(),
  parentCallId: z.string(),
  parentTaskId: z.number(),
  taskId: z.number(),
  name: z.string(),
  status: z.enum(['pending', 'running', 'sleeping', 'waiting', 'done']),
  arguments: z.record(z.string(), z.unknown()).default({}),
  output: z.string().optional(),
  details: z.unknown().optional(),
  summary: z
    .object({
      isError: z.boolean(),
      error: z.string().optional(),
    })
    .optional(),
})

const liveStateSchema = z.object({
  run: z.object({ taskId: z.number() }).optional(),
  generation: z
    .object({
      attempt: z.number(),
      message: z.record(z.string(), z.unknown()).optional(),
      retry: z.object({ at: z.number(), error: z.string() }).optional(),
    })
    .optional(),
  tools: z.array(toolSlotSchema).optional(),
  nestedTools: z.array(nestedToolSlotSchema).optional(),
  compactions: z.array(z.object({ taskId: z.number(), trigger: z.string() })).optional(),
  compactionFailure: z
    .object({ taskId: z.number(), trigger: z.string(), error: z.string() })
    .optional(),
  runFailure: z
    .object({
      taskId: z.number(),
      reason: z.string(),
      detail: z.string().optional(),
    })
    .optional(),
})

const inboxEntrySchema = z.object({ kind: z.string().optional() }).passthrough().optional()

const inboxItemSchema = z.discriminatedUnion('mode', [
  z.object({
    id: z.number(),
    mode: z.literal('steer'),
    content: z.unknown(),
    entry: inboxEntrySchema,
  }),
  z.object({
    id: z.number(),
    mode: z.literal('followUp'),
    content: z.unknown(),
    entry: inboxEntrySchema,
  }),
  z.object({
    id: z.number(),
    mode: z.literal('write'),
    entry: inboxEntrySchema,
  }),
])

const inboxStateSchema = z.object({
  items: z.array(inboxItemSchema).default([]),
})

export type ParsedToolSlot = z.infer<typeof toolSlotSchema>
export type ParsedNestedToolSlot = z.infer<typeof nestedToolSlotSchema>
export type ParsedLiveState = z.infer<typeof liveStateSchema>
export type ParsedInboxItem = z.infer<typeof inboxItemSchema>

export function parseLiveState(docs: Readonly<Record<string, unknown>>): ParsedLiveState {
  const parsed = liveStateSchema.safeParse(docs[LiveDoc.definition.kind])
  return parsed.success ? parsed.data : {}
}

export function parseInboxItems(docs: Readonly<Record<string, unknown>>): ParsedInboxItem[] {
  const parsed = inboxStateSchema.safeParse(docs[InboxDoc.definition.kind])
  return parsed.success ? parsed.data.items : []
}

export function hasQueuedCompactionWrite(items: readonly ParsedInboxItem[]): boolean {
  return items.some((item) => item.mode === 'write' && item.entry?.kind === CompactionEntry.kind)
}

export function inboxItemText(
  item: ParsedInboxItem,
  lookup?: (submissionId: number) => string | undefined
): string {
  if (item.mode === 'write') return '(write)'
  const fromLookup = lookup?.(item.id)
  if (fromLookup !== undefined) return fromLookup
  if (typeof item.content === 'string') return item.content
  if (Array.isArray(item.content)) {
    const joined = item.content
      .flatMap((part) => {
        if (typeof part !== 'object' || part === null) return []
        const rec = part as Record<string, unknown>
        return rec.type === 'text' && typeof rec.text === 'string' ? [rec.text] : []
      })
      .join('')
    if (joined) return joined
  }
  return '(queued message)'
}

export function isUserQueuedItem(
  item: ParsedInboxItem
): item is Extract<ParsedInboxItem, { mode: 'steer' | 'followUp' }> {
  return (
    (item.mode === 'steer' || item.mode === 'followUp') &&
    item.entry?.kind !== ORCHESTRATOR_REVIEW_ENTRY_KIND
  )
}

export function inboxSignature(items: readonly ParsedInboxItem[]): string {
  return items
    .filter(isUserQueuedItem)
    .map((item) => `${item.id}:${item.mode}`)
    .join(',')
}

export interface TextParts {
  text: string
  textIndex: number
  thinking: string
  thinkingIndex: number
}

export function textPartsOf(content: unknown): TextParts {
  let text = ''
  let textIndex = -1
  let thinking = ''
  let thinkingIndex = -1
  if (!Array.isArray(content)) return { text, textIndex, thinking, thinkingIndex }
  for (let i = 0; i < content.length; i += 1) {
    const block = content[i]
    if (typeof block !== 'object' || block === null) continue
    const rec = block as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string') {
      if (textIndex < 0) textIndex = i
      text += rec.text
    } else if (rec.type === 'thinking' && typeof rec.thinking === 'string') {
      if (thinkingIndex < 0) thinkingIndex = i
      thinking += rec.thinking
    }
  }
  return { text, textIndex, thinking, thinkingIndex }
}

export function makeDeltaEvent(
  type: 'text_delta' | 'thinking_delta',
  message: AssistantMessage | Record<string, unknown>,
  contentIndex: number,
  delta: string
): Record<string, unknown> {
  return {
    type: 'message_update',
    message,
    assistantMessageEvent: {
      type,
      contentIndex: Math.max(contentIndex, 0),
      delta,
      partial: message,
    },
  }
}

export function toolCallIdsOf(message: AssistantMessage): string[] {
  const ids: string[] = []
  for (const part of message.content) {
    if (part.type === 'toolCall') ids.push(part.id)
  }
  return ids
}
