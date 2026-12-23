import type { OpenPiAPI } from '../ipc/api'
import {
  artifactDetailSchema,
  listArtifactsResultSchema,
  type SandboxedArtifactDetail,
  type SandboxedArtifactSummary,
} from '../ipc/sandboxedArtifacts'
import { z } from 'zod'
import type { WebTabState } from './webOpenPiState'

const deleteArtifactResultSchema = z.object({ deleted: z.boolean() })

export function createWebArtifactMethods(state: WebTabState) {
  return {
    listSandboxedArtifacts: async (conversationId: number): Promise<SandboxedArtifactSummary[]> => {
      const result = await state.client.rpc(
        'artifact.list',
        { conversationId },
        listArtifactsResultSchema
      )
      return result.artifacts
    },
    getSandboxedArtifact: (id: string): Promise<SandboxedArtifactDetail> =>
      state.client.rpc('artifact.get', { id }, artifactDetailSchema),
    setSandboxedArtifactState: (id: string, nextState: unknown): Promise<SandboxedArtifactDetail> =>
      state.client.rpc('artifact.setState', { id, state: nextState }, artifactDetailSchema),
    deleteSandboxedArtifact: async (id: string): Promise<boolean> => {
      const result = await state.client.rpc('artifact.delete', { id }, deleteArtifactResultSchema)
      return result.deleted
    },
  } satisfies Partial<OpenPiAPI>
}
