import type { ExtensionResponseMessage, Message, ToolCard } from '../types/session'
import type { SessionEvent } from './ipc'
import { isNestedToolEvent } from './nestedToolEvents'
import {
  applyLifecycleSystemEvent,
  contentToText,
  durationFrom,
  resultText,
  usageToMessageMetrics,
} from './sessionEventHelpers'
import { patchToolCard } from './sessionToolPatch'

export { formatCompactionEndText } from './sessionEventHelpers'

/** The two ctx.ui prompt events, as declared in sessionEventKnownSchema. */
export type UiPromptSessionEvent = Extract<
  SessionEvent,
  { type: 'ui_prompt_start' | 'ui_prompt_end' }
>

/**
 * The session event union keeps an open extension branch whose `type` is any
 * string, so a `type` check cannot narrow on its own. This returns the declared
 * shape the schema already validated, or null for every other event.
 */
export function asUiPromptEvent(event: SessionEvent): UiPromptSessionEvent | null {
  if (event.type !== 'ui_prompt_start' && event.type !== 'ui_prompt_end') return null
  // SAFETY: sessionEventKnownSchema validated id/kind/title for these two types.
  return event as UiPromptSessionEvent
}

export function applySessionEvent(
  messages: Message[],
  event: SessionEvent,
  currentModelName?: string | null,
  currentTurnStartMs?: number | null
): Message[] {
  /*
   * PERF: no upfront spread. Each case creates `next` only when it actually
   * needs to modify the array. Early-exit paths and the `default` case return
   * the original `messages` reference so downstream memos (groupMessages,
   * aggregateUsage) see no change and skip recomputation.
   */
  // A tool's nested calls (codemode `tools.*`) never get their own card.
  if (isNestedToolEvent(event)) return messages
  switch (event.type) {
    case 'message_start': {
      const msg = event.message as { role: string; content?: unknown; timestamp?: number }
      if (msg.role === 'user') {
        return [
          ...messages,
          {
            id: `u-${msg.timestamp ?? Date.now()}`,
            role: 'user',
            text: contentToText(msg.content),
            toolCards: [],
            timestamp: msg.timestamp,
          },
        ]
      }
      if (msg.role === 'assistant') {
        return [
          ...messages,
          {
            id: `a-${msg.timestamp ?? Date.now()}`,
            role: 'assistant',
            text: '',
            toolCards: [],
            streaming: true,
            timestamp: msg.timestamp,
            modelName: currentModelName || undefined,
          },
        ]
      }
      if (msg.role === 'custom') {
        const custom = msg as {
          customType?: string
          content?: unknown
          details?: { level?: 'info' | 'warn' | 'error' }
          display?: boolean
          timestamp?: number
        }
        if (custom.display === false) return messages
        const raw = contentToText(custom.content)
        if (!raw.trim()) return messages
        // Extension command output (e.g. /fff-health) renders as a
        // distinct response card in the conversation, not as a user
        // prompt or a code block in an assistant message.
        const id = `ext-${custom.timestamp ?? Date.now()}`
        const extMsg: ExtensionResponseMessage = {
          id,
          role: 'extension',
          text: raw,
          commandName: '',
          level: custom.details?.level ?? 'info',
          timestamp: custom.timestamp ?? Date.now(),
        }
        return [...messages, extMsg]
      }
      return messages
    }

    case 'message_update': {
      // Hot path: fired 100s–1000s of times during streaming.
      // Only copy when there is an actual delta to apply.
      const last = messages.at(-1)
      if (!last || last.role !== 'assistant') return messages
      type AssistantMsg = { text: string; thinking?: string } & typeof last
      const lastA = last as AssistantMsg
      const assistantEvent = event.assistantMessageEvent as
        | { type: string; delta?: string }
        | undefined
      if (assistantEvent?.type === 'text_delta' && assistantEvent.delta) {
        const next = [...messages]
        next[next.length - 1] = { ...lastA, text: lastA.text + assistantEvent.delta }
        return next
      }
      if (assistantEvent?.type === 'thinking_delta' && assistantEvent.delta) {
        const next = [...messages]
        next[next.length - 1] = {
          ...lastA,
          thinking: (lastA.thinking ?? '') + assistantEvent.delta,
        }
        return next
      }
      return messages // no applicable delta — no copy
    }

    case 'message_end': {
      const msg = event.message as { role: string; timestamp?: number; usage?: unknown }
      const last = messages.at(-1)
      if (last?.role !== 'assistant') return messages
      const durationMs = durationFrom(currentTurnStartMs, msg.timestamp)
      const next = [...messages]
      const updated: Message = { ...last, streaming: false }
      if (msg.usage) Object.assign(updated, usageToMessageMetrics(msg.usage))
      if (durationMs) updated.durationMs = durationMs
      next[next.length - 1] = updated
      return next
    }

    case 'tool_execution_start': {
      const last = messages.at(-1)
      if (!last || last.role !== 'assistant') return messages
      type AssistantMsg = { toolCards: ToolCard[] } & typeof last
      const lastA = last as AssistantMsg
      const toolCallId = event.toolCallId as string
      // A card for this call may already exist: history builds one for every call in the last
      // assistant message, and a call that was still running at a reopen ends without ever having
      // been started in this feed. Appending blindly showed the same call twice.
      // Only for a real id: a provider that sends none gives every call `""`, and two parallel calls
      // would then collapse into one card — trading a duplicate for a lost card. History never
      // builds a card for an empty id, so the reopen case never needs this check for one.
      const known =
        toolCallId !== '' && lastA.toolCards.some((card) => card.toolCallId === toolCallId)
      const next = [...messages]
      next[next.length - 1] = {
        ...lastA,
        toolCards: known
          ? lastA.toolCards
          : [
              ...lastA.toolCards,
              {
                toolCallId,
                toolName: event.toolName as string,
                args: (event.args ?? {}) as Record<string, unknown>,
                output: '',
                isError: false,
                streaming: true,
                startedAt: Date.now(),
              },
            ],
      }
      return next
    }

    case 'tool_execution_update': {
      // Also a hot path during long-running tool calls.
      const output = resultText(event.partialResult)
      const partialDetails =
        event.details && typeof event.details === 'object'
          ? (event.details as Record<string, unknown>)
          : undefined
      return (
        patchToolCard(messages, event.toolCallId as string, (card) =>
          partialDetails
            ? { ...card, output, details: { ...card.details, ...partialDetails } }
            : { ...card, output }
        ) ?? messages
      )
    }

    case 'tool_execution_end': {
      const output = resultText(event.result)
      const endDetails =
        event.details && typeof event.details === 'object'
          ? (event.details as Record<string, unknown>)
          : undefined
      return (
        patchToolCard(messages, event.toolCallId as string, (card) => {
          const base = { ...card, output, isError: !!event.isError, streaming: false }
          return endDetails ? { ...base, details: endDetails } : base
        }) ?? messages
      )
    }

    default:
      return applyLifecycleSystemEvent(messages, event) ?? messages
  }
}
