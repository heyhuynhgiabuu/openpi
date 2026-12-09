import type {
  OpenPiConversationEntry,
  SessionHistoryMessage,
  SessionHistoryPage,
  SessionHistoryToolCard,
} from '../../src/lib/ipc'

/**
 * Adapts `OpenPiConversationEntry` lists into `SessionHistoryPage` so `IPC.GET_SESSION_MESSAGES`
 * serves durable conversations in Slice 3.3 before Slice 3.4 switches the Desktop renderer and
 * Phase 9 PWA directly to `OpenPiConversationView` + `chord/delta`.
 */

function extractTextAndThinking(content: unknown): {
  text: string
  thinking?: string
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>
} {
  if (typeof content === 'string') return { text: content, toolCalls: [] }
  if (!Array.isArray(content)) return { text: '', toolCalls: [] }
  const textParts: string[] = []
  const thinkingParts: string[] = []
  const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = []
  for (const part of content) {
    if (typeof part !== 'object' || part === null) continue
    const rec = part as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string') {
      textParts.push(rec.text)
    } else if (rec.type === 'thinking' && typeof rec.thinking === 'string') {
      thinkingParts.push(rec.thinking)
    } else if (
      rec.type === 'toolCall' &&
      typeof rec.id === 'string' &&
      typeof rec.name === 'string'
    ) {
      const args =
        typeof rec.arguments === 'object' && rec.arguments !== null
          ? (rec.arguments as Record<string, unknown>)
          : {}
      toolCalls.push({ id: rec.id, name: rec.name, args })
    }
  }
  const thinking = thinkingParts.join('\n')
  return thinking
    ? { text: textParts.join(''), thinking, toolCalls }
    : { text: textParts.join(''), toolCalls }
}

export function entriesToSessionHistoryPage(
  entries: readonly OpenPiConversationEntry[],
  hasMoreBefore: boolean,
  beforeEntryId: number | null,
  limit: number
): SessionHistoryPage {
  const messages: SessionHistoryMessage[] = []
  const cardsByCallId = new Map<string, SessionHistoryToolCard>()

  for (const entry of entries) {
    const id = String(entry.id)
    switch (entry.role) {
      case 'user': {
        const { text } = extractTextAndThinking(entry.content)
        messages.push({ id, role: 'user', text, toolCards: [], timestamp: entry.timestamp })
        break
      }
      case 'assistant': {
        const { text, thinking, toolCalls } = extractTextAndThinking(entry.content)
        const toolCards: SessionHistoryToolCard[] = toolCalls.map((call) => {
          const card: SessionHistoryToolCard = {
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
        const { text } = extractTextAndThinking(entry.content)
        const existing = entry.toolCallId ? cardsByCallId.get(entry.toolCallId) : undefined
        if (existing) {
          existing.output = text
          existing.isError = entry.isError === true
        } else {
          messages.push({
            id,
            role: 'assistant',
            text: '',
            toolCards: [
              {
                toolCallId: entry.toolCallId ?? id,
                toolName: entry.toolName ?? 'tool',
                output: text,
                isError: entry.isError === true,
                args: {},
                streaming: false,
              },
            ],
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
      case 'compaction':
        messages.push({
          id,
          role: 'assistant',
          text: `[Context compacted]\n${entry.compactionSummary ?? ''}`,
          toolCards: [],
          timestamp: entry.timestamp,
        })
        break
      case 'system':
      case 'custom':
        break
      default: {
        const _exhaustive: never = entry.role
        return _exhaustive
      }
    }
  }

  return {
    messages,
    hasMoreBefore,
    nextBeforeEntryId: beforeEntryId !== null ? String(beforeEntryId) : null,
    limit,
  }
}
