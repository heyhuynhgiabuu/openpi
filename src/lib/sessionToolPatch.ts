import type { Message, ToolCard } from '../types/session'

/**
 * Patch one tool card wherever it lives, by `toolCallId`.
 *
 * The live handlers used to look only at `messages.at(-1)`, so a tool that finished after the next
 * user message had been appended updated nothing and its card kept `output: ''` until a reload.
 * A tool result identifies its card by id, so the owning message is findable from the end.
 *
 * Returns null when no message owns the id, so a caller can leave the list untouched rather than
 * allocating a new array for nothing.
 *
 * An empty id is not an id. Providers that send none give every call `""`
 * (`pi-ai` `openai-completions` does `id: toolCall.id || ''`), so scanning back for one would find
 * an older turn's card and overwrite a finished result with this turn's. `tool_execution_start`
 * already treats `""` as "not a real id"; the same rule has to hold here, which means such a call
 * may only patch the current message.
 */
export function patchToolCard(
  messages: Message[],
  toolCallId: string,
  patch: (card: ToolCard) => ToolCard
): Message[] | null {
  const floor = toolCallId === '' ? Math.max(0, messages.length - 1) : 0
  for (let index = messages.length - 1; index >= floor; index -= 1) {
    const message = messages[index]
    if (!message || !('toolCards' in message)) continue
    const cards = message.toolCards
    if (!cards.some((card) => card.toolCallId === toolCallId)) continue
    const next = [...messages]
    next[index] = {
      ...message,
      toolCards: cards.map((card) => (card.toolCallId === toolCallId ? patch(card) : card)),
    }
    return next
  }
  return null
}
