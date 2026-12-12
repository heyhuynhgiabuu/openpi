/**
 * Window-wide holder count for durable conversation-view subscriptions.
 *
 * Main keeps one live subscription per window + conversation, so two consumers in the
 * same window (the main pane and a subagent inspector tab) share it. Every acquire still
 * subscribes, so the newcomer receives a fresh base snapshot; only the last release
 * unsubscribes.
 */
const holders = new Map<number, number>()

export function acquireConversationView(conversationId: number): void {
  holders.set(conversationId, (holders.get(conversationId) ?? 0) + 1)
  void window.openpi.subscribeConversationView(conversationId).catch(() => undefined)
}

export function releaseConversationView(conversationId: number): void {
  const count = holders.get(conversationId) ?? 0
  if (count > 1) {
    holders.set(conversationId, count - 1)
    return
  }
  holders.delete(conversationId)
  void window.openpi.unsubscribeConversationView(conversationId).catch(() => undefined)
}
