import { z } from 'zod'
import {
  attachmentListResultSchema,
  attachmentSummarySchema,
  attachmentTicketResponseSchema,
  type ConversationAttachment,
} from '../ipc/attachments'
import type { OpenPiAPI } from '../ipc/api'
import type { WebTabState } from './webOpenPiState'

const uploadResponseSchema = z.object({
  ok: z.literal(true),
  attachment: attachmentSummarySchema,
})

const deleteResultSchema = z.object({ deleted: z.boolean() })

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
      const mimeType = file.type || 'application/octet-stream'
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
