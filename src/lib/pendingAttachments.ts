import { createSignal } from 'solid-js'
import type { ConversationAttachment } from './ipc/attachments'

const [pendingByConv, setPendingByConv] = createSignal<Record<number, ConversationAttachment[]>>({})

export function getPendingAttachments(conversationId: number | null): ConversationAttachment[] {
  if (conversationId === null) return []
  return pendingByConv()[conversationId] ?? []
}

export function addPendingAttachment(attachment: ConversationAttachment): void {
  setPendingByConv((prev) => ({
    ...prev,
    [attachment.conversationId]: [...(prev[attachment.conversationId] ?? []), attachment],
  }))
}

export function removePendingAttachment(conversationId: number, id: string): void {
  setPendingByConv((prev) => ({
    ...prev,
    [conversationId]: (prev[conversationId] ?? []).filter((a) => a.id !== id),
  }))
}

export function takePendingAttachments(conversationId: number): ConversationAttachment[] {
  const current = pendingByConv()[conversationId] ?? []
  if (current.length === 0) return []
  setPendingByConv((prev) => {
    const next = { ...prev }
    delete next[conversationId]
    return next
  })
  return current
}

export function restorePendingAttachments(
  conversationId: number,
  items: readonly ConversationAttachment[]
): void {
  if (items.length === 0) return
  setPendingByConv((prev) => ({
    ...prev,
    [conversationId]: [...items, ...(prev[conversationId] ?? [])],
  }))
}
