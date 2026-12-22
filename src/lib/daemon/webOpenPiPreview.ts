import type { OpenPiAPI } from '../ipc/api'
import { setHtmlPreviewResultSchema, type SetHtmlPreviewResult } from '../ipc'
import type { WebTabState } from './webOpenPiState'

export function createWebPreviewMethods(state: WebTabState) {
  return {
    setHtmlPreview: (html: string, previousToken?: string): Promise<SetHtmlPreviewResult> =>
      state.client.rpc(
        'preview.set',
        previousToken ? { html, previousToken } : { html },
        setHtmlPreviewResultSchema
      ),
    disposeHtmlPreview: async (token: string): Promise<void> => {
      await state.client.rpc('preview.dispose', { token })
    },
  } satisfies Partial<OpenPiAPI>
}
