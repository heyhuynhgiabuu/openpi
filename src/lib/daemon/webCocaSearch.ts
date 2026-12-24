import type { OpenPiAPI } from '../ipc/api'
import { sessionSearchResultSchema, type SessionSearchHit } from '../ipc/sessionSearch'
import type { WebTabState } from './webOpenPiState'

export function createWebSearchMethods(state: WebTabState) {
  return {
    searchSessionsFts: async (input: {
      query: string
      workspacePath?: string
      limit?: number
    }): Promise<SessionSearchHit[]> => {
      const result = await state.client.rpc('sessions.searchFts', input, sessionSearchResultSchema)
      return result.hits
    },
  } satisfies Partial<OpenPiAPI>
}
