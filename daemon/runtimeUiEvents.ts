import { parseAskQuestionResponse } from '../src/lib/askQuestionTypes'
import {
  extensionUiResponseSchema,
  PREAPPLY_REVIEW_MARKER,
  type ExtensionUiRequest,
} from '../src/lib/extensionUiTypes'
import { validateRemoteAskQuestionAnswers } from '../electron/remote/askQuestionGate'
import {
  clearDurablePending,
  interceptExtensionUi,
  resolveFromRenderer,
  withdrawFromPromptEnd,
} from '../electron/remote/extensionUiBridge'
import type { GateRegistry } from '../electron/remote/gates'
import type { SseHub } from '../electron/remote/sse'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import type { DurableMainHost } from '../electron/session/durableMainTypes'

export interface DaemonUiEventController {
  bindHub(hub: SseHub): void
  getPendingRequests(): ExtensionUiRequest[]
  handleRuntimeMessage(message: SidecarMessage, getHost: () => DurableMainHost | null): void
  resolveWebExtensionUi(
    rawResponse: unknown,
    options: { controlEnabled: boolean; resolveHost: () => DurableMainHost | null }
  ): { status: number; body: unknown }
  clear(): void
}

function isDisallowedWhileControlOff(
  request: ExtensionUiRequest | undefined,
  response: ReturnType<typeof extensionUiResponseSchema.parse>
): boolean {
  if (response.rememberScope === 'always') return true
  if (!request) return false
  if (request.method === 'editor') return true
  if (request.method === 'input' && !request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER)) {
    return true
  }
  return false
}

export function createDaemonUiEventController(registry: GateRegistry): DaemonUiEventController {
  const pendingUi = new Map<string, ExtensionUiRequest>()
  let hub: SseHub | null = null

  return {
    bindHub(nextHub) {
      hub = nextHub
    },

    getPendingRequests() {
      return [...pendingUi.values()]
    },

    handleRuntimeMessage(message, getHost) {
      if (message.type === 'extension_ui_request') {
        pendingUi.set(message.request.id, message.request)
        interceptExtensionUi({
          request: message.request,
          openGate: (gate) =>
            registry.open({
              kind: gate.kind ?? 'confirm',
              title: gate.title,
              summary: gate.summary,
              attribution: gate.attribution,
              payload: gate.payload,
              ttlMs: gate.ttlMs,
            }),
          settle: (gate, approved) =>
            registry.settleLocally(gate.gate.id, { approved, via: 'desktop' }),
          withdraw: (gate) => registry.withdraw(gate.gate.id),
          relay: (response) => {
            pendingUi.delete(response.id)
            hub?.broadcastExtensionUiDismissed(response.id)
            getHost()?.resolveExtensionUi(response)
          },
        })
        hub?.broadcastExtensionUiRequest(message.request)
        return
      }
      if (message.type === 'session_event') {
        const evt = message.event as { type?: string; id?: string }
        if (evt.type === 'ui_prompt_end' && typeof evt.id === 'string') {
          pendingUi.delete(evt.id)
          withdrawFromPromptEnd(evt.id)
          hub?.broadcastExtensionUiDismissed(evt.id)
        }
        hub?.onSessionEvent(evt)
      }
    },

    resolveWebExtensionUi(rawResponse, options) {
      const parsed = extensionUiResponseSchema.safeParse(rawResponse)
      if (!parsed.success) {
        return { status: 400, body: { error: 'invalid_request' } }
      }
      const response = parsed.data
      const pendingRequest = pendingUi.get(response.id)
      if (!options.controlEnabled) {
        if (isDisallowedWhileControlOff(pendingRequest, response)) {
          return { status: 403, body: { error: 'remote_control_disabled' } }
        }
        if (pendingRequest?.method === 'ask_question' && response.cancelled !== true) {
          const decoded = parseAskQuestionResponse(response.value)
          const checked = validateRemoteAskQuestionAnswers(
            pendingRequest.questions,
            decoded?.answers,
            false
          )
          if (!checked.ok) {
            return { status: checked.status, body: { error: checked.error } }
          }
        }
      }
      const outcome = resolveFromRenderer(response)
      if (outcome === 'drop') {
        return { status: 409, body: { error: 'already_resolved' } }
      }
      if (!pendingUi.has(response.id)) {
        return { status: 410, body: { error: 'expired' } }
      }
      pendingUi.delete(response.id)
      const relayed = options.resolveHost()?.resolveExtensionUi(response) ?? false
      hub?.broadcastExtensionUiDismissed(response.id)
      return { status: 200, body: { ok: true, data: { resolved: relayed } } }
    },

    clear() {
      pendingUi.clear()
      clearDurablePending()
    },
  }
}
