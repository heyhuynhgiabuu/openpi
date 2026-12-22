import type { ExportSessionBundleResult } from '../ipc'
import type { OpenPiAPI } from '../ipc/api'
import {
  CF_ACCESS_EXPIRED_MESSAGE,
  isCfAccessInvalidResponse,
  isDeviceUnauthorizedResponse,
} from './cfAccessResponse'
import type { WebTabState } from './webOpenPiState'

function parseAttachmentFilename(header: string | null, fallback: string): string {
  if (!header) return fallback
  const match = /filename="([A-Za-z0-9._-]+)"/.exec(header)
  return match?.[1] ?? fallback
}

export function createWebExportMethods(state: WebTabState) {
  return {
    exportSessionBundle: async (): Promise<ExportSessionBundleResult> => {
      const conversationId = state.activeConversationId
      if (conversationId === null) {
        return { status: 'error', message: 'No active session' }
      }
      await state.client.openFileSession()
      const url = `${state.client.baseUrl}/api/files/export/${encodeURIComponent(String(conversationId))}`
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        redirect: 'manual',
      })
      if (await isCfAccessInvalidResponse(response)) {
        return { status: 'error', message: CF_ACCESS_EXPIRED_MESSAGE }
      }
      if (await isDeviceUnauthorizedResponse(response)) {
        return {
          status: 'error',
          message: 'Session expired or device was revoked. Pair again to continue.',
        }
      }
      if (!response.ok) {
        if (response.status === 429) {
          return { status: 'error', message: 'Too many concurrent exports. Try again shortly.' }
        }
        return {
          status: 'error',
          message: `Session export failed (HTTP ${response.status}).`,
        }
      }
      const fallback = `openpi-session-${conversationId}.jsonl`
      const filename = parseAttachmentFilename(
        response.headers.get('content-disposition'),
        fallback
      )
      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      try {
        const anchor = document.createElement('a')
        anchor.href = objectUrl
        anchor.download = filename
        anchor.rel = 'noopener'
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
      } finally {
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      }
      return { status: 'downloaded', filename }
    },
  } satisfies Partial<OpenPiAPI>
}
