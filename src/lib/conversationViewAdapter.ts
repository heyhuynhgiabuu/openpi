import { z } from 'zod'
import type {
  OpenPiConversationEntry,
  OpenPiConversationView,
  OpenPiSubagentNode,
  SessionHistoryMessage,
} from './ipc'
import type { Message, SystemMessage, ToolCard } from '../types/session'
import { appendLiveMessages, parseViewContent } from './conversationViewLive'

/**
 * Pure adapter projecting `OpenPiConversationView` (+ prepended older entries) into the Desktop
 * renderer's `Message[]` timeline and derived reactive flags (Slice 3.4).
 * Zero Solid/DOM/Node imports.
 */

const DURABLE_PATH_RE = /^durable:\/\/([1-9]\d*)$/
const MAX_STEP_DURATION_MS = 10 * 60_000
const recordSchema = z.record(z.string(), z.unknown())

export function parseDurableConversationId(sessionFile: string | null | undefined): number | null {
  if (!sessionFile) return null
  const match = DURABLE_PATH_RE.exec(sessionFile)
  if (!match?.[1]) return null
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function mergeUniqueEntries(
  older: readonly OpenPiConversationEntry[],
  current: readonly OpenPiConversationEntry[]
): OpenPiConversationEntry[] {
  if (older.length === 0) return [...current]
  const seen = new Set<number>()
  const merged: OpenPiConversationEntry[] = []
  for (const entry of older) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    merged.push(entry)
  }
  for (const entry of current) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    merged.push(entry)
  }
  return merged
}

export function conversationViewToMessages(
  view: OpenPiConversationView,
  olderEntries: readonly OpenPiConversationEntry[] = []
): Message[] {
  const entries = mergeUniqueEntries(olderEntries, view.entries)
  const messages: Message[] = []
  const cardsByCallId = new Map<string, ToolCard>()
  let prevEventMs: number | null = null

  for (const entry of entries) {
    const id = String(entry.id)
    const entryMs =
      typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
        ? entry.timestamp
        : null
    switch (entry.role) {
      case 'user': {
        const { text, images } = parseViewContent(entry.content)
        const user: SessionHistoryMessage = {
          id,
          role: 'user',
          text,
          toolCards: [],
          timestamp: entry.timestamp,
        }
        if (images.length > 0) user.images = images
        messages.push(user)
        prevEventMs = entryMs
        break
      }
      case 'assistant': {
        const { text, thinking, toolCalls } = parseViewContent(entry.content)
        const toolCards: ToolCard[] = toolCalls.map((call) => {
          const card: ToolCard = {
            toolCallId: call.id,
            toolName: call.name,
            output: '',
            isError: false,
            args: call.args,
            streaming: false,
          }
          cardsByCallId.set(call.id, card)
          return card
        })
        const msg: SessionHistoryMessage = {
          id,
          role: 'assistant',
          text,
          toolCards,
          timestamp: entry.timestamp,
        }
        if (prevEventMs !== null && entryMs !== null && entryMs > prevEventMs) {
          const delta = entryMs - prevEventMs
          if (delta <= MAX_STEP_DURATION_MS) msg.durationMs = delta
        }
        if (entryMs !== null) prevEventMs = entryMs
        if (thinking) msg.thinking = thinking
        if (entry.model) msg.modelName = entry.model
        if (entry.usage) {
          if (entry.usage.input !== undefined) msg.inputTokens = entry.usage.input
          if (entry.usage.output !== undefined) msg.outputTokens = entry.usage.output
          if (entry.usage.cacheRead !== undefined) msg.cacheReadTokens = entry.usage.cacheRead
          if (entry.usage.cacheWrite !== undefined) msg.cacheWriteTokens = entry.usage.cacheWrite
          if (entry.usage.totalTokens !== undefined) msg.totalTokens = entry.usage.totalTokens
          if (entry.usage.cost !== undefined) msg.cost = entry.usage.cost
        }
        messages.push(msg)
        break
      }
      case 'toolResult': {
        const { text } = parseViewContent(entry.content)
        const existing = entry.toolCallId ? cardsByCallId.get(entry.toolCallId) : undefined
        if (existing) {
          existing.output = text
          existing.isError = entry.isError === true
          const details = recordSchema.safeParse(entry.details)
          if (details.success) existing.details = details.data
        } else {
          const card: ToolCard = {
            toolCallId: entry.toolCallId ?? id,
            toolName: entry.toolName ?? 'tool',
            output: text,
            isError: entry.isError === true,
            args: {},
            streaming: false,
          }
          const details = recordSchema.safeParse(entry.details)
          if (details.success) card.details = details.data
          messages.push({
            id,
            role: 'assistant',
            text: '',
            toolCards: [card],
            timestamp: entry.timestamp,
          })
        }
        break
      }
      case 'bash': {
        const bash = entry.bash
        messages.push({
          id,
          role: 'assistant',
          text: '',
          toolCards: [
            {
              toolCallId: `bash-${id}`,
              toolName: 'bash',
              output: bash?.output ?? '',
              isError:
                bash?.cancelled === true || (bash?.exitCode !== undefined && bash.exitCode !== 0),
              args: bash ? { command: bash.command } : {},
              streaming: false,
            },
          ],
          timestamp: entry.timestamp,
        })
        break
      }
      case 'compaction': {
        const sys: SystemMessage = {
          id,
          role: 'system',
          kind: 'compaction',
          text: 'Context compacted',
          done: true,
        }
        if (entry.compactionSummary) sys.summary = entry.compactionSummary
        messages.push(sys)
        break
      }
      case 'system':
      case 'custom':
        break
      default: {
        const _exhaustive: never = entry.role
        return _exhaustive
      }
    }
  }

  appendLiveMessages(view, cardsByCallId, messages)
  return messages
}

export interface DerivedConversationViewState {
  isStreaming: boolean
  steeringQueue: string[]
  followUpQueue: string[]
  sessionName: string | null
  subagents: OpenPiSubagentNode[]
}

export function extractViewDerivedState(
  view: OpenPiConversationView | null
): DerivedConversationViewState {
  if (!view) {
    return {
      isStreaming: false,
      steeringQueue: [],
      followUpQueue: [],
      sessionName: null,
      subagents: [],
    }
  }
  return {
    isStreaming: view.status === 'running' || view.status === 'compacting',
    steeringQueue: view.queue.steering,
    followUpQueue: view.queue.followUp,
    sessionName: view.sessionName,
    subagents: view.subagents,
  }
}
