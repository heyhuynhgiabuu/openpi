import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import { createReviewAsk, type ReviewAsk } from '../pi/durable/reviewAsk'
import type { SidecarMessage } from '../pi/hostProtocol'

/**
 * Main-process extension UI / pre-apply review prompt gate for `DurableMainHost`.
 * Routes prompts directly to Main IPC & Remote bridge with zero sidecar involvement.
 */

export const DURABLE_REVIEW_TIMEOUT_MS = 600_000

export interface MainExtensionUiGate {
  ask: ReviewAsk
  resolve(response: ExtensionUiResponse): boolean
  cancelAll(): void
}

interface PendingEntry {
  resolve: (response: ExtensionUiResponse) => void
  timer: ReturnType<typeof setTimeout>
}

export function createMainExtensionUiGate(deps: {
  emitSidecarMessage: (message: SidecarMessage) => void
  log: (level: 'info' | 'warn' | 'error', text: string) => void
  /** Reports a prompt open/close to the activity tracker, scoped by conversation. */
  onPrompt?: (
    conversationId: number | undefined,
    phase: 'start' | 'end',
    request: ExtensionUiRequest
  ) => void
}): MainExtensionUiGate {
  const pendingUi = new Map<string, PendingEntry>()

  const fulfill = (response: ExtensionUiResponse): boolean => {
    const entry = pendingUi.get(response.id)
    if (!entry) return false
    pendingUi.delete(response.id)
    clearTimeout(entry.timer)
    entry.resolve(response)
    return true
  }

  const ask = createReviewAsk({
    send: (request: ExtensionUiRequest) =>
      deps.emitSidecarMessage({ type: 'extension_ui_request', request }),
    register: (id, timeoutMs, resolve, _reject) => {
      const timer = setTimeout(() => {
        fulfill({ id, cancelled: true })
      }, timeoutMs)
      pendingUi.set(id, { resolve, timer })
    },
    fulfill,
    log: (level, text) => deps.log(level, text),
    emitPrompt: (phase, request, conversationId) => {
      deps.onPrompt?.(conversationId, phase, request)
      const event: Record<string, unknown> = {
        type: phase === 'start' ? 'ui_prompt_start' : 'ui_prompt_end',
        reason: 'ui_prompt',
        id: request.id,
        kind: request.method,
        title: request.title,
      }
      if (conversationId !== undefined) event.conversationId = conversationId
      deps.emitSidecarMessage({ type: 'session_event', event })
    },
    defaultTimeoutMs: DURABLE_REVIEW_TIMEOUT_MS,
  })

  return {
    ask,
    resolve: fulfill,
    cancelAll(): void {
      for (const [id, entry] of [...pendingUi]) {
        pendingUi.delete(id)
        clearTimeout(entry.timer)
        entry.resolve({ id, cancelled: true })
      }
    },
  }
}
