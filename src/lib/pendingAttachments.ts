import { createSignal } from 'solid-js'
import { parseDurableConversationId } from './conversationViewAdapter'
import type { ConversationAttachment } from './ipc/attachments'

const [pendingByConv, setPendingByConv] = createSignal<Record<number, ConversationAttachment[]>>({})
const [uploadingCountByConv, setUploadingCountByConv] = createSignal<Record<number, number>>({})
const inflightUploadsByConv = new Map<number, Set<Promise<void>>>()

export const parseConversationIdFromSessionKey = parseDurableConversationId

export function getPendingAttachments(conversationId: number | null): ConversationAttachment[] {
  if (conversationId === null) return []
  return pendingByConv()[conversationId] ?? []
}

export function getUploadingAttachmentCount(conversationId: number | null): number {
  if (conversationId === null) return 0
  return uploadingCountByConv()[conversationId] ?? 0
}

export function getPendingOrUploadingCount(conversationId: number | null): number {
  if (conversationId === null) return 0
  return (
    (pendingByConv()[conversationId]?.length ?? 0) + (uploadingCountByConv()[conversationId] ?? 0)
  )
}

export function hasPendingAttachmentsForSession(sessionKey: string | null | undefined): boolean {
  const convId = parseConversationIdFromSessionKey(sessionKey)
  return convId !== null && getPendingOrUploadingCount(convId) > 0
}

export function trackPendingUpload<T>(conversationId: number, work: Promise<T>): Promise<T> {
  setUploadingCountByConv((prev) => ({
    ...prev,
    [conversationId]: (prev[conversationId] ?? 0) + 1,
  }))
  const settled = work.then(
    () => undefined,
    () => undefined
  )
  let bucket = inflightUploadsByConv.get(conversationId)
  if (!bucket) {
    bucket = new Set<Promise<void>>()
    inflightUploadsByConv.set(conversationId, bucket)
  }
  bucket.add(settled)
  void settled.finally(() => {
    const active = inflightUploadsByConv.get(conversationId)
    if (active) {
      active.delete(settled)
      if (active.size === 0) inflightUploadsByConv.delete(conversationId)
    }
    setUploadingCountByConv((prev) => {
      const nextCount = (prev[conversationId] ?? 1) - 1
      if (nextCount > 0) return { ...prev, [conversationId]: nextCount }
      const next = { ...prev }
      delete next[conversationId]
      return next
    })
  })
  return work
}

export function hasActivePendingUploads(conversationId: number | null): boolean {
  if (conversationId === null) return false
  const active = inflightUploadsByConv.get(conversationId)
  return Boolean(active && active.size > 0)
}

export async function waitForPendingUploads(conversationId: number | null): Promise<void> {
  if (conversationId === null) return
  for (;;) {
    const active = inflightUploadsByConv.get(conversationId)
    if (!active || active.size === 0) return
    await Promise.all([...active])
  }
}

export function waitForSessionUploads(sessionKey: string | null | undefined): Promise<void> {
  return waitForPendingUploads(parseConversationIdFromSessionKey(sessionKey))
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

export async function waitAndTakePendingAttachments(
  conversationId: number
): Promise<ConversationAttachment[]> {
  await waitForPendingUploads(conversationId)
  return takePendingAttachments(conversationId)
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
