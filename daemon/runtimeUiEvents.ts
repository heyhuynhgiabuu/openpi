import { z } from 'zod'
import { encodeAskQuestionResponse, parseAskQuestionResponse } from '../src/lib/askQuestionTypes'
import {
  extensionUiResponseSchema,
  PREAPPLY_REVIEW_MARKER,
  preapplyReviewSchema,
  type ExtensionUiRequest,
  type ExtensionUiResponse,
} from '../src/lib/extensionUiTypes'
import { validateRemoteAskQuestionAnswers } from '../server/remote/askQuestionGate'
import {
  clearDurablePending,
  interceptExtensionUi,
  resolveFromRenderer,
  withdrawFromPromptEnd,
} from '../server/remote/extensionUiBridge'
import type { GateRegistry } from '../server/remote/gates'
import type { SseHub } from '../server/remote/sse'
import type { SidecarMessage } from '../server/pi/hostProtocol'
import type { DurableMainHost } from '../server/session/durableMainTypes'

export interface DaemonUiPushHooks {
  onOpened(request: ExtensionUiRequest): void
  onDismissed(id: string): void
}

export interface DaemonUiEventController {
  bindHub(hub: SseHub): void
  bindPushHooks(hooks: DaemonUiPushHooks | null): void
  isPending(id: string): boolean
  getPendingRequests(): ExtensionUiRequest[]
  handleRuntimeMessage(message: SidecarMessage, getHost: () => DurableMainHost | null): void
  resolveWebExtensionUi(
    rawResponse: unknown,
    options: { controlEnabled: boolean; resolveHost: () => DurableMainHost | null }
  ): Promise<{ status: number; body: unknown }>
  clear(): void
}

const MAX_SETTLED_IDS = 256

const markedReviewAnswerSchema = z
  .object({
    approved: z.array(z.number().int().nonnegative().safe()),
    remember: z.boolean().optional(),
  })
  .strict()

function validateApprovedIndexes(rawIndexes: unknown, hunkCount: number): number[] | null {
  if (!Array.isArray(rawIndexes)) return null
  const seen = new Set<number>()
  for (const item of rawIndexes) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item >= hunkCount) {
      return null
    }
    seen.add(item)
  }
  return [...seen].sort((a, b) => a - b)
}

function normalizeWhileControlOff(
  request: ExtensionUiRequest | undefined,
  response: ExtensionUiResponse
): { ok: true; response: ExtensionUiResponse } | { ok: false; status: number; error: string } {
  if (response.rememberScope !== undefined && response.rememberScope !== 'once') {
    return { ok: false, status: 403, error: 'remote_control_disabled' }
  }
  if (response.remember === true) {
    return { ok: false, status: 403, error: 'remote_control_disabled' }
  }
  if (!request || response.cancelled === true) return { ok: true, response }

  if (request.method === 'editor') {
    return { ok: false, status: 403, error: 'remote_control_disabled' }
  }
  if (request.method === 'select') {
    if (typeof response.value !== 'string' || !request.options.includes(response.value)) {
      return { ok: false, status: 400, error: 'invalid_selection' }
    }
    return { ok: true, response }
  }
  if (request.method === 'preapply_review') {
    const indexes = validateApprovedIndexes(response.approved ?? [], request.review.hunks.length)
    if (!indexes) return { ok: false, status: 400, error: 'invalid_request' }
    return { ok: true, response: { id: response.id, approved: indexes, remember: false } }
  }
  if (request.method === 'input') {
    if (!request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER)) {
      return { ok: false, status: 403, error: 'remote_control_disabled' }
    }
    let review: ReturnType<typeof preapplyReviewSchema.safeParse>
    let payload: ReturnType<typeof markedReviewAnswerSchema.safeParse>
    try {
      review = preapplyReviewSchema.safeParse(
        JSON.parse(request.placeholder.slice(PREAPPLY_REVIEW_MARKER.length))
      )
      payload = markedReviewAnswerSchema.safeParse(JSON.parse(response.value ?? ''))
    } catch {
      return { ok: false, status: 400, error: 'invalid_request' }
    }
    if (!review.success || !payload.success) {
      return { ok: false, status: 400, error: 'invalid_request' }
    }
    if (payload.data.remember === true) {
      return { ok: false, status: 403, error: 'remote_control_disabled' }
    }
    const indexes = validateApprovedIndexes(payload.data.approved, review.data.hunks.length)
    if (!indexes) return { ok: false, status: 400, error: 'invalid_request' }
    return {
      ok: true,
      response: { id: response.id, value: JSON.stringify({ approved: indexes, remember: false }) },
    }
  }
  if (request.method === 'ask_question') {
    const decoded = parseAskQuestionResponse(response.value)
    const checked = validateRemoteAskQuestionAnswers(request.questions, decoded?.answers, false)
    if (!checked.ok) return checked
    return {
      ok: true,
      response: { id: response.id, value: encodeAskQuestionResponse(checked.payload) },
    }
  }
  return { ok: true, response }
}

export function createDaemonUiEventController(registry: GateRegistry): DaemonUiEventController {
  const pendingUi = new Map<string, ExtensionUiRequest>()
  const settledIds = new Set<string>()
  const inFlight = new Set<string>()
  let hub: SseHub | null = null
  let pushHooks: DaemonUiPushHooks | null = null

  const rememberSettled = (id: string): void => {
    settledIds.add(id)
    while (settledIds.size > MAX_SETTLED_IDS) {
      const oldest = settledIds.values().next().value
      if (oldest === undefined) break
      settledIds.delete(oldest)
    }
  }

  return {
    bindHub(nextHub) {
      hub = nextHub
    },

    bindPushHooks(hooks) {
      pushHooks = hooks
    },

    isPending(id) {
      return pendingUi.has(id)
    },

    getPendingRequests() {
      return [...pendingUi.values()]
    },

    handleRuntimeMessage(message, getHost) {
      if (message.type === 'extension_ui_request') {
        pendingUi.set(message.request.id, message.request)
        pushHooks?.onOpened(message.request)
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
            rememberSettled(response.id)
            pushHooks?.onDismissed(response.id)
            hub?.broadcastExtensionUiDismissed(response.id)
            getHost()?.resolveExtensionUi(response)
          },
        })
        hub?.broadcastExtensionUiRequest(message.request)
        return
      }
      if (message.type === 'session_event') {
        const evt = message.event as { type?: string; id?: string; conversationId?: unknown }
        if (evt.type === 'ui_prompt_end' && typeof evt.id === 'string') {
          pendingUi.delete(evt.id)
          withdrawFromPromptEnd(evt.id)
          pushHooks?.onDismissed(evt.id)
          hub?.broadcastExtensionUiDismissed(evt.id)
        }
        if (
          (evt.type === 'ui_prompt_start' || evt.type === 'ui_prompt_end') &&
          typeof evt.conversationId === 'number' &&
          Number.isSafeInteger(evt.conversationId) &&
          evt.conversationId > 0
        ) {
          hub?.broadcastConversationEvent(evt.conversationId, evt)
        }
        hub?.onSessionEvent(evt)
      }
    },

    async resolveWebExtensionUi(rawResponse, options) {
      const parsed = extensionUiResponseSchema.safeParse(rawResponse)
      if (!parsed.success) {
        return { status: 400, body: { error: 'invalid_request' } }
      }
      let response = parsed.data
      const pendingRequest = pendingUi.get(response.id)
      if (!options.controlEnabled) {
        const checked = normalizeWhileControlOff(pendingRequest, response)
        if (!checked.ok) {
          return { status: checked.status, body: { error: checked.error } }
        }
        response = checked.response
      }
      if (!pendingUi.has(response.id)) {
        if (settledIds.has(response.id)) {
          return { status: 409, body: { error: 'already_resolved' } }
        }
        return { status: 410, body: { error: 'expired' } }
      }
      if (inFlight.has(response.id)) {
        return { status: 409, body: { error: 'already_resolved' } }
      }
      const host = options.resolveHost()
      if (!host) {
        return { status: 503, body: { error: 'host_unavailable' } }
      }
      inFlight.add(response.id)
      let relayed = false
      try {
        relayed = host.resolveExtensionUiAsync
          ? await host.resolveExtensionUiAsync(response)
          : host.resolveExtensionUi(response)
      } catch {
        relayed = false
      } finally {
        inFlight.delete(response.id)
      }
      if (!relayed) {
        return { status: 409, body: { error: 'relay_rejected' } }
      }
      resolveFromRenderer(response)
      rememberSettled(response.id)
      pushHooks?.onDismissed(response.id)
      if (pendingUi.delete(response.id)) hub?.broadcastExtensionUiDismissed(response.id)
      return { status: 200, body: { ok: true, data: { resolved: true } } }
    },

    clear() {
      pendingUi.clear()
      settledIds.clear()
      inFlight.clear()
      clearDurablePending()
    },
  }
}
