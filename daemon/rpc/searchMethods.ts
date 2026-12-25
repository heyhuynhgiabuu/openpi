import { canonicalizePath } from '../../server/session/sessionEntryUtils'
import type { SessionSearchIndex } from '../../server/session/sessionSearchIndex'
import { sessionSearchRequestSchema } from '../../src/lib/ipc/sessionSearch'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, type RpcMethodSpec } from './types'

export function buildSearchRpcMethods(deps: {
  readonly searchIndex: SessionSearchIndex
  readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
}): ReadonlyArray<[string, RpcMethodSpec]> {
  return [
    [
      'sessions.searchFts',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: sessionSearchRequestSchema,
        handler: async ({ query, workspacePath, limit }) => {
          const normalizedWorkspace = workspacePath ? canonicalizePath(workspacePath) : undefined
          const hits = await deps.searchIndex.search({
            query,
            workspacePath: normalizedWorkspace,
            limit,
            registeredWorkspacesOnly: true,
          })
          const authorizedHits = []
          for (const hit of hits) {
            if (await deps.isAuthorizedConversation(hit.conversationId)) authorizedHits.push(hit)
          }
          return { hits: authorizedHits }
        },
      }),
    ],
  ]
}
