import { z } from 'zod'

export const ATTACHMENT_ID_RE = /^[a-f0-9]{16}-[A-Za-z0-9._-]{1,80}$/
export const ATTACHMENT_MAX_FILE_BYTES = 25 * 1024 * 1024
export const ATTACHMENT_MAX_BYTES_PER_CONV = 100 * 1024 * 1024
export const ATTACHMENT_MAX_FILES_PER_CONV = 64
export const ATTACHMENT_MAX_GLOBAL_BYTES = 500 * 1024 * 1024
export const ATTACHMENT_URL_RE =
  /^\/api\/files\/attachment\/[1-9]\d*\/[a-f0-9]{16}-[A-Za-z0-9._-]{1,80}$/

export const attachmentSummarySchema = z.object({
  id: z.string().regex(ATTACHMENT_ID_RE),
  conversationId: z.number().int().positive(),
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(128),
  size: z.number().int().positive().max(ATTACHMENT_MAX_FILE_BYTES),
  path: z.string().min(1),
  url: z.string().regex(ATTACHMENT_URL_RE),
  createdAt: z.string().min(1),
})
export type ConversationAttachment = z.infer<typeof attachmentSummarySchema>

export const attachmentTicketRequestSchema = z
  .object({
    conversationId: z.number().int().positive(),
    fileName: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(128),
    size: z.number().int().min(1).max(ATTACHMENT_MAX_FILE_BYTES),
  })
  .strict()

export const attachmentTicketResponseSchema = z.object({
  ok: z.literal(true),
  ticket: z.string().min(1),
  uploadUrl: z.string().min(1),
  expiresAt: z.number(),
  ttlSeconds: z.number(),
  maxBytes: z.number(),
})
export type AttachmentTicketResponse = z.infer<typeof attachmentTicketResponseSchema>

export const attachmentListRequestSchema = z
  .object({ conversationId: z.number().int().positive() })
  .strict()
export const attachmentListResultSchema = z.object({
  attachments: z.array(attachmentSummarySchema),
})

export const attachmentDeleteRequestSchema = z
  .object({
    conversationId: z.number().int().positive(),
    id: z.string().regex(ATTACHMENT_ID_RE),
  })
  .strict()

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Formats persisted attachments as read-only XML tags prepended to a prompt so the agent inspects
 * them via `read` or `bash` without base64-inflating model context.
 */
export function formatAttachedFilesPromptBlock(
  attachments: readonly Pick<ConversationAttachment, 'path' | 'name' | 'mimeType' | 'size'>[]
): string {
  if (attachments.length === 0) return ''
  const lines = attachments.map(
    (a) =>
      `<attached_file path="${escapeXmlAttr(a.path)}" name="${escapeXmlAttr(a.name)}" mime="${escapeXmlAttr(a.mimeType)}" size="${a.size}"/>`
  )
  return [
    'Attached files (read-only; inspect via read or bash tools as needed):',
    ...lines,
    '',
  ].join('\n')
}
