import { z } from 'zod'

import { promptImageMimeTypeSchema } from './session'

export const sessionMessagesRequestSchema = z.object({
  path: z.string().min(1),
  /** Maximum rendered messages to return. Main caps this defensively. */
  limit: z.number().int().positive().max(500).optional(),
  /** Return the page immediately before this rendered message entry id. */
  beforeEntryId: z.string().min(1).optional(),
  /** Read the branch ending at this entry instead of the file's last entry. */
  leafId: z.string().min(1).optional(),
})
export type SessionMessagesRequest = z.infer<typeof sessionMessagesRequestSchema>

export const sessionHistoryToolCardSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()),
  output: z.string(),
  isError: z.boolean(),
  streaming: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
  startedAt: z.number().optional(),
})
export type SessionHistoryToolCard = z.infer<typeof sessionHistoryToolCardSchema>

export const sessionHistoryImageSchema = z.object({
  data: z.string().min(1),
  mimeType: promptImageMimeTypeSchema,
})
export type SessionHistoryImage = z.infer<typeof sessionHistoryImageSchema>

export const sessionHistoryMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  images: z.array(sessionHistoryImageSchema).optional(),
  thinking: z.string().optional(),
  toolCards: z.array(sessionHistoryToolCardSchema),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
  totalTokens: z.number().optional(),
  durationMs: z.number().optional(),
  cost: z.number().optional(),
  streaming: z.boolean().optional(),
  /** Count of streamed tool calls whose arguments are still preparing before execution starts. */
  preparingToolCount: z.number().int().nonnegative().optional(),
  /**
   * Epoch ms of the message itself, when the file recorded one. Live events carry the same value
   * for the same message, which is what lets a history load recognise a message it already
   * rendered live instead of showing it twice.
   */
  timestamp: z.number().optional(),
  /** Display name of the model that produced this message */
  modelName: z.string().optional(),
})
export type SessionHistoryMessage = z.infer<typeof sessionHistoryMessageSchema>

export const sessionHistoryPageSchema = z.object({
  messages: z.array(sessionHistoryMessageSchema),
  hasMoreBefore: z.boolean(),
  nextBeforeEntryId: z.string().nullable(),
  limit: z.number(),
})
export type SessionHistoryPage = z.infer<typeof sessionHistoryPageSchema>

export const remoteSessionUpdateSchema = sessionHistoryPageSchema.extend({
  sessionFile: z.string(),
  updatedAt: z.number(),
})
export type RemoteSessionUpdate = z.infer<typeof remoteSessionUpdateSchema>

// ─── Archived & deleted sessions ────────────────────────────────────────────

export const archivedSessionItemSchema = z.object({
  archivedPath: z.string(),
  originalPath: z.string(),
  title: z.string(),
  workspaceName: z.string(),
  /** File mtime in ms */
  archivedAt: z.number(),
})
export type ArchivedSessionItem = z.infer<typeof archivedSessionItemSchema>

export const unarchiveSessionsRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
})
export type UnarchiveSessionsRequest = z.infer<typeof unarchiveSessionsRequestSchema>

export const archiveSessionsRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
})
export type ArchiveSessionsRequest = z.infer<typeof archiveSessionsRequestSchema>

export const archiveSessionsResultSchema = z.object({
  archived: z.number(),
  skipped: z.number(),
})
export type ArchiveSessionsResult = z.infer<typeof archiveSessionsResultSchema>

export const deleteSessionsRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
})
export type DeleteSessionsRequest = z.infer<typeof deleteSessionsRequestSchema>

export const deleteSessionRequestSchema = z.object({
  path: z.string().min(1),
})
export type DeleteSessionRequest = z.infer<typeof deleteSessionRequestSchema>

export const deleteSessionsResultSchema = z.object({
  deleted: z.number(),
  failed: z.number(),
})
export type DeleteSessionsResult = z.infer<typeof deleteSessionsResultSchema>

// ─── Session export bundle ───────────────────────────────────────────────────

export const exportedFileSchema = z.object({
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string(),
})
export type ExportedFile = z.infer<typeof exportedFileSchema>

export const exportSessionBundleResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('cancelled') }),
  z.object({
    status: z.literal('downloaded'),
    filename: z.string(),
  }),
  z.object({
    status: z.literal('exported'),
    outDir: z.string(),
    sessionId: z.string(),
    files: z.array(exportedFileSchema),
    subSessionTaskIds: z.array(z.string()),
    warnings: z.array(z.string()),
  }),
  z.object({ status: z.literal('error'), message: z.string() }),
])
export type ExportSessionBundleResult = z.infer<typeof exportSessionBundleResultSchema>
