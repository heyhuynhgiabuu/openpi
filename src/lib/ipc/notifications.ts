import { z } from 'zod'

/** Terminal/attention event kinds persisted in the notifications inbox. */
export const notificationKindSchema = z.enum(['finished', 'needs_input', 'error', 'aborted'])
export type NotificationKind = z.infer<typeof notificationKindSchema>

export const notificationItemSchema = z.object({
  id: z.number().int().positive(),
  conversationId: z.number().int(),
  sessionPath: z.string().min(1),
  kind: notificationKindSchema,
  title: z.string().max(200),
  reason: z.string().max(200).nullable(),
  snippet: z.string().max(200),
  createdAt: z.string().min(1),
  readAt: z.string().min(1).nullable(),
})
export type NotificationItem = z.infer<typeof notificationItemSchema>

export const notificationListSchema = z.array(notificationItemSchema).max(200)
export const notificationUnreadCountSchema = z.number().int().nonnegative()

export const notificationSnapshotSchema = z.object({
  items: notificationListSchema,
  unreadCount: notificationUnreadCountSchema,
})
export type NotificationSnapshot = z.infer<typeof notificationSnapshotSchema>

export const markNotificationsReadSchema = z.object({
  ids: z.array(z.number().int().positive()).max(200),
})
