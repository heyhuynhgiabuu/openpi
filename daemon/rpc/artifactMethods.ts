import { ArtifactStoreError, type ArtifactStore } from '../../server/services/artifactStore'
import {
  deleteArtifactRequestSchema,
  getArtifactRequestSchema,
  listArtifactsRequestSchema,
  setArtifactStateRequestSchema,
} from '../../src/lib/ipc/sandboxedArtifacts'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

const STATE_RATE_WINDOW_MS = 60_000
const MAX_STATE_WRITES_PER_MINUTE = 120
const MAX_STATE_RPC_BODY_BYTES = 128 * 1024

export function buildArtifactRpcMethods(deps: {
  readonly artifactStore: ArtifactStore
  readonly isAuthorizedConversation: (conversationId: number) => boolean | Promise<boolean>
  readonly now?: () => number
}): ReadonlyArray<[string, RpcMethodSpec]> {
  const now = deps.now ?? Date.now
  const stateWritesByDevice = new Map<number, number[]>()

  const checkStateRateLimit = (deviceId: number) => {
    const ts = now()
    const cutoff = ts - STATE_RATE_WINDOW_MS
    if (stateWritesByDevice.size > 128) {
      for (const [id, timestamps] of stateWritesByDevice.entries()) {
        const active = timestamps.filter((stamp) => stamp > cutoff)
        if (active.length === 0) stateWritesByDevice.delete(id)
        else stateWritesByDevice.set(id, active)
      }
    }
    const recent = (stateWritesByDevice.get(deviceId) ?? []).filter((stamp) => stamp > cutoff)
    if (recent.length >= MAX_STATE_WRITES_PER_MINUTE) {
      stateWritesByDevice.set(deviceId, recent)
      return {
        status: 429,
        body: { error: 'rate_limited', message: 'Too many artifact state updates' },
      }
    }
    recent.push(ts)
    stateWritesByDevice.set(deviceId, recent)
    return null
  }

  const mapError = (err: unknown): never => {
    if (err instanceof ArtifactStoreError) {
      throw new RpcError(err.status, err.code, err.message)
    }
    throw err
  }

  return [
    [
      'artifact.list',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: listArtifactsRequestSchema,
        handler: async ({ conversationId }) => {
          if (!(await deps.isAuthorizedConversation(conversationId))) {
            throw new RpcError(404, 'not_found', 'Conversation not found')
          }
          return { artifacts: await deps.artifactStore.list(conversationId) }
        },
      }),
    ],
    [
      'artifact.get',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: getArtifactRequestSchema,
        handler: async ({ id }) => {
          const item = await deps.artifactStore.get(id)
          if (!item || !(await deps.isAuthorizedConversation(item.conversationId))) {
            throw new RpcError(404, 'artifact_not_found', 'Artifact not found')
          }
          return item
        },
      }),
    ],
    [
      'artifact.setState',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: MAX_STATE_RPC_BODY_BYTES,
        beforeBody: checkStateRateLimit,
        schema: setArtifactStateRequestSchema,
        handler: async ({ id, state }) => {
          const existing = await deps.artifactStore.get(id)
          if (!existing || !(await deps.isAuthorizedConversation(existing.conversationId))) {
            throw new RpcError(404, 'artifact_not_found', 'Artifact not found')
          }
          try {
            const updated = await deps.artifactStore.setState(id, state)
            if (!updated) throw new RpcError(404, 'artifact_not_found', 'Artifact not found')
            return updated
          } catch (err) {
            return mapError(err)
          }
        },
      }),
    ],
    [
      'artifact.delete',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: deleteArtifactRequestSchema,
        handler: async ({ id }) => {
          const existing = await deps.artifactStore.get(id)
          if (!existing || !(await deps.isAuthorizedConversation(existing.conversationId))) {
            throw new RpcError(404, 'artifact_not_found', 'Artifact not found')
          }
          return { deleted: await deps.artifactStore.delete(id) }
        },
      }),
    ],
  ]
}
