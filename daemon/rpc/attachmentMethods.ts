import type { ConversationAttachmentStore } from '../attachmentStore'
import {
  attachmentDeleteRequestSchema,
  attachmentListRequestSchema,
} from '../../src/lib/ipc/attachments'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export function buildAttachmentRpcMethods(deps: {
  readonly attachmentStore: ConversationAttachmentStore
  readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
}): ReadonlyArray<[string, RpcMethodSpec]> {
  return [
    [
      'attachments.list',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: attachmentListRequestSchema,
        handler: async ({ conversationId }) => {
          if (!(await deps.isAuthorizedConversation(conversationId))) {
            throw new RpcError(404, 'not_found', 'Conversation not found')
          }
          return { attachments: deps.attachmentStore.list(conversationId) }
        },
      }),
    ],
    [
      'attachments.delete',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: attachmentDeleteRequestSchema,
        handler: async ({ conversationId, id }) => {
          if (!(await deps.isAuthorizedConversation(conversationId))) {
            throw new RpcError(404, 'not_found', 'Conversation not found')
          }
          return { deleted: deps.attachmentStore.delete(conversationId, id) }
        },
      }),
    ],
  ]
}
