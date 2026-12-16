import { z } from 'zod'
import {
  promptImageMimeTypeSchema,
  type OpenPiConversationView,
  type PromptImage,
  type SessionHistoryMessage,
} from './ipc'
import type { Message, SystemMessage, ToolCard } from '../types/session'

/**
 * Projects `OpenPiConversationView.live` (streaming assistant message, live tool slots,
 * nested tool slots, active compactions, retry, runFailure) into Desktop renderer messages.
 * Zero Solid/DOM/Node imports.
 */

const recordSchema = z.record(z.string(), z.unknown())
const contentPartSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
    thinking: z.string().optional(),
    id: z.string().optional(),
    name: z.string().optional(),
    arguments: z.unknown().optional(),
    data: z.string().optional(),
    mimeType: z.string().optional(),
  })
  .passthrough()

const streamingMessageSchema = z
  .object({
    content: z.unknown().optional(),
    model: z.string().optional(),
    timestamp: z.number().optional(),
  })
  .passthrough()

export function parseViewContent(content: unknown): {
  text: string
  thinking?: string
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>
  images: PromptImage[]
} {
  if (typeof content === 'string') return { text: content, toolCalls: [], images: [] }
  if (!Array.isArray(content)) return { text: '', toolCalls: [], images: [] }
  const textParts: string[] = []
  const thinkingParts: string[] = []
  const images: PromptImage[] = []
  const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = []
  for (const part of content) {
    const parsed = contentPartSchema.safeParse(part)
    if (!parsed.success) continue
    const rec = parsed.data
    if (rec.type === 'text' && rec.text !== undefined) {
      textParts.push(rec.text)
    } else if (rec.type === 'thinking' && rec.thinking !== undefined) {
      thinkingParts.push(rec.thinking)
    } else if (rec.type === 'toolCall' && rec.id !== undefined && rec.name !== undefined) {
      const args = recordSchema.safeParse(rec.arguments)
      toolCalls.push({ id: rec.id, name: rec.name, args: args.success ? args.data : {} })
    } else if (rec.type === 'image' && rec.data !== undefined && rec.data.length > 0) {
      // Only raster types ever reach the DOM — never SVG/HTML, even in base64.
      const mime = promptImageMimeTypeSchema.safeParse(rec.mimeType)
      if (mime.success) images.push({ data: rec.data, mimeType: mime.data })
    }
  }
  const thinking = thinkingParts.join('\n')
  const text = textParts.join('')
  return thinking ? { text, thinking, toolCalls, images } : { text, toolCalls, images }
}

export function appendLiveMessages(
  view: OpenPiConversationView,
  cardsByCallId: Map<string, ToolCard>,
  messages: Message[]
): void {
  const { live } = view
  const liveMsgParsed =
    live.streamingMessage !== undefined
      ? streamingMessageSchema.safeParse(live.streamingMessage)
      : null

  const parsedContent: ReturnType<typeof parseViewContent> =
    liveMsgParsed?.success === true
      ? parseViewContent(liveMsgParsed.data.content)
      : { text: '', toolCalls: [], images: [] }

  const activeSlotIds = new Set(live.tools.map((slot) => slot.callId))
  const liveCards = new Map<string, ToolCard>()
  let preparingToolCount = 0
  for (const call of parsedContent.toolCalls) {
    if (!activeSlotIds.has(call.id) && !cardsByCallId.has(call.id)) {
      preparingToolCount += 1
      continue
    }
    liveCards.set(call.id, {
      toolCallId: call.id,
      toolName: call.name,
      output: '',
      isError: false,
      args: call.args,
      streaming: true,
    })
  }

  for (const slot of live.tools) {
    const committed = cardsByCallId.get(slot.callId)
    if (committed) {
      if (slot.output !== undefined) committed.output = slot.output
      committed.streaming = slot.status !== 'done'
      const details = recordSchema.safeParse(slot.details)
      if (details.success) committed.details = details.data
      continue
    }
    const prev = liveCards.get(slot.callId)
    const card: ToolCard = prev ?? {
      toolCallId: slot.callId,
      toolName: slot.name,
      output: '',
      isError: false,
      args: {},
      streaming: slot.status !== 'done',
    }
    if (slot.output !== undefined) card.output = slot.output
    card.streaming = slot.status !== 'done'
    const details = recordSchema.safeParse(slot.details)
    if (details.success) card.details = details.data
    liveCards.set(slot.callId, card)
  }

  for (const nested of live.nestedTools) {
    liveCards.set(nested.callId, {
      toolCallId: nested.callId,
      toolName: nested.name,
      output: nested.output ?? nested.summary?.error ?? '',
      isError: nested.summary?.isError === true,
      args: nested.arguments,
      streaming: nested.status !== 'done',
    })
  }

  if (
    (liveMsgParsed !== null && liveMsgParsed.success) ||
    liveCards.size > 0 ||
    preparingToolCount > 0
  ) {
    const liveMessage: SessionHistoryMessage = {
      id: `live-${view.conversationId}`,
      role: 'assistant',
      text: parsedContent.text,
      toolCards: [...liveCards.values()],
      streaming: true,
    }
    if (preparingToolCount > 0) liveMessage.preparingToolCount = preparingToolCount
    if (parsedContent.thinking) liveMessage.thinking = parsedContent.thinking
    if (liveMsgParsed?.success && liveMsgParsed.data.model) {
      liveMessage.modelName = liveMsgParsed.data.model
    } else if (view.model?.name) {
      liveMessage.modelName = view.model.name
    }
    if (liveMsgParsed?.success && liveMsgParsed.data.timestamp !== undefined) {
      liveMessage.timestamp = liveMsgParsed.data.timestamp
    }
    messages.push(liveMessage)
  }

  for (const comp of live.compactions) {
    messages.push({
      id: `live-compaction-${comp.taskId}`,
      role: 'system',
      kind: 'compaction',
      text: 'Compacting conversation context…',
      done: false,
      reason: comp.trigger,
    })
  }
  if (live.retry) {
    messages.push({
      id: `live-retry-${live.retry.attempt}`,
      role: 'system',
      kind: 'retry',
      text: `Retrying (attempt ${live.retry.attempt}): ${live.retry.error}`,
      done: false,
    })
  }
  if (live.compactionFailure) {
    messages.push({
      id: `live-compaction-failure-${view.conversationId}`,
      role: 'system',
      kind: 'compaction',
      text: `Compaction failed: ${live.compactionFailure.error}`,
      done: true,
    })
  }
  if (live.runFailure) {
    const failure: SystemMessage = {
      id: `live-failure-${view.conversationId}`,
      role: 'system',
      kind: 'extension',
      text: live.runFailure.detail
        ? `${live.runFailure.reason}: ${live.runFailure.detail}`
        : live.runFailure.reason,
      done: true,
    }
    if (live.runFailure.authProvider !== undefined) {
      failure.authProvider = live.runFailure.authProvider
    }
    messages.push(failure)
  }
}
