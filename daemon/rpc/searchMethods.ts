import { canonicalizeLocalPath } from '../../server/services/protectedPathsNorm'
import type { SessionSearchIndex } from '../../server/session/sessionSearchIndex'
import { sessionSearchRequestSchema } from '../../src/lib/ipc/sessionSearch'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, type RpcMethodSpec } from './types'

export function buildSearchRpcMethods(deps: {
  readonly searchIndex: SessionSearchIndex
  readonly isAuthorizedConversation: (conversationId: number) => boolean
}): ReadonlyArray<[string, RpcMethodSpec]> {
  return [
    [
      'sessions.searchFts',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: sessionSearchRequestSchema,
        handler: async ({ query, workspacePath, limit }) => {
          const normalizedWorkspace =
            workspacePath && !isRemoteWorkspaceKey(workspacePath)
              ? canonicalizeLocalPath(workspacePath)
              : workspacePath
          const hits = await deps.searchIndex.search({
            query,
            workspacePath: normalizedWorkspace,
            limit,
          })
          return {
            hits: hits.filter((hit) => deps.isAuthorizedConversation(hit.conversationId)),
          }
        },
      }),
    ],
  ]
}
