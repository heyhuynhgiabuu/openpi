import { z } from 'zod'
import {
  attachmentListResultSchema,
  attachmentSummarySchema,
  attachmentTicketResponseSchema,
  type ConversationAttachment,
} from '../ipc/attachments'
import type { OpenPiAPI } from '../ipc/api'
import { isRemoteWorkspaceKey } from '../workspaceLocation'
import type { WebTabState } from './webOpenPiState'

const uploadResponseSchema = z.object({
  ok: z.literal(true),
  attachment: attachmentSummarySchema,
})

const deleteResultSchema = z.object({ deleted: z.boolean() })

const EXTENSION_MIME_FALLBACKS = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.pdf', 'application/pdf'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.flac', 'audio/flac'],
  ['.m4a', 'audio/mp4'],
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
  ['.zip', 'application/zip'],
  ['.gz', 'application/gzip'],
  ['.json', 'application/json'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.txt', 'text/plain'],
  ['.log', 'text/plain'],
  ['.md', 'text/markdown'],
  ['.xml', 'application/xml'],
  ['.yaml', 'application/yaml'],
  ['.yml', 'application/yaml'],
])

export function resolveUploadAttachmentMime(fileName: string, browserType: string): string {
  const trimmed = browserType.trim()
  if (trimmed) return trimmed
  const normalized = fileName.trim().replace(/[.\s]+$/, '')
  const dot = normalized.lastIndexOf('.')
  const ext = dot > 0 ? normalized.slice(dot).toLowerCase() : ''
  return EXTENSION_MIME_FALLBACKS.get(ext) ?? 'application/octet-stream'
}

export function createWebAttachmentMethods(state: WebTabState) {
  return {
    listConversationAttachments: async (
      conversationId: number
    ): Promise<ConversationAttachment[]> => {
      const result = await state.client.rpc(
        'attachments.list',
        { conversationId },
        attachmentListResultSchema
      )
      return result.attachments
    },
    deleteConversationAttachment: async (conversationId: number, id: string): Promise<boolean> => {
      const result = await state.client.rpc(
        'attachments.delete',
        { conversationId, id },
        deleteResultSchema
      )
      return result.deleted
    },
    uploadConversationAttachment: async (
      conversationId: number,
      file: File
    ): Promise<ConversationAttachment> => {
      if (
        state.activeConversationId === conversationId &&
        (isRemoteWorkspaceKey(state.activeCwd) || isRemoteWorkspaceKey(state.activeRootCwd))
      ) {
        throw new Error('File uploads are not supported for remote SSH conversations')
      }
      const mimeType = resolveUploadAttachmentMime(file.name, file.type)
      const ticketRes = await state.client.requestJsonTicket(
        '/api/attachments/ticket',
        {
          conversationId,
          fileName: file.name,
          mimeType,
          size: file.size,
        },
        attachmentTicketResponseSchema
      )
      const bytes = new Uint8Array(await file.arrayBuffer())
      const uploaded = await state.client.putTicketBytes(
        `/api/attachments/${encodeURIComponent(ticketRes.ticket)}`,
        mimeType,
        bytes,
        uploadResponseSchema
      )
      return uploaded.attachment
    },
  } satisfies Partial<OpenPiAPI>
}
