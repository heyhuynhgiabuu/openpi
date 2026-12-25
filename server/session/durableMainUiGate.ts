import type {
  ExtensionUiContext,
  ExtensionUiRequest,
  ExtensionUiResponse,
} from '../../src/lib/extensionUiTypes'
import type { PendingUiGateSummary } from '../pi/durable/multiHarnessTypes'
import { createReviewAsk, type ReviewAsk } from '../pi/durable/reviewAsk'
import type { SidecarMessage } from '../pi/hostProtocol'

/**
 * Main-process extension UI / pre-apply review prompt gate for `DurableMainHost`.
 *
 * Policy and pre-apply review hooks park durably via `parkAtGate` (`{ sleep: { signals } }`)
 * with persisted metadata — zero volatile 10-minute `setTimeout` auto-cancellation so pending
 * approvals survive app restart and reload into Electron UI & Remote clients.
 * `ask` remains available for non-hook interactive callers (e.g. browser tools, unit tests).
 */

export const DURABLE_REVIEW_TIMEOUT_MS = 600_000

export interface MainExtensionUiGate {
  ask: ReviewAsk
  /** Surface a durably parked (or rehydrated) `beforeTool` gate to Electron UI & Remote clients. */
  onDurableGateOpened(gate: PendingUiGateSummary): void
  /** Dismiss a durably parked gate once its signal has been delivered. */
  onDurableGateClosed(gate: PendingUiGateSummary): void
  /** Bind the harness signal resolver so `resolve()` wakes durable parked tool tasks. */
  bindDurableResolver(resolver: (response: ExtensionUiResponse) => Promise<boolean>): void
  /** Conversation id for a currently tracked durable gate, if known in memory. */
  getDurableGateConversationId(gateId: string): number | undefined
  resolve(response: ExtensionUiResponse): boolean
  resolveAsync(response: ExtensionUiResponse): Promise<boolean>
  cancelAll(): void
}

interface PendingEntry {
  resolve: (response: ExtensionUiResponse) => void
  timer: ReturnType<typeof setTimeout>
}

export function createMainExtensionUiGate(deps: {
  emitSidecarMessage: (message: SidecarMessage) => void
  log: (level: 'info' | 'warn' | 'error', text: string) => void
  isGateConversationAllowed?: (conversationId: number) => boolean | Promise<boolean>
  /** Reports a prompt open/close to the activity tracker, scoped by conversation. */
  onPrompt?: (
    conversationId: number | undefined,
    phase: 'start' | 'end',
    request: ExtensionUiRequest
  ) => void
  /** Optional async resolver attaching workspace/session/subagent attribution onto UI prompts. */
  resolveGateContext?: (conversationId: number) => Promise<ExtensionUiContext | undefined>
}): MainExtensionUiGate {
  const pendingUi = new Map<string, PendingEntry>()
  const durableGates = new Map<string, PendingUiGateSummary>()
  const inFlightOpens = new Map<string, symbol>()
  let openGeneration = 0
  let resolveDurable: ((response: ExtensionUiResponse) => Promise<boolean>) | null = null

  const emitPromptEvent = (
    phase: 'start' | 'end',
    request: ExtensionUiRequest,
    conversationId?: number
  ): void => {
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
  }

  const fulfillVolatile = (response: ExtensionUiResponse): boolean => {
    const entry = pendingUi.get(response.id)
    if (!entry) return false
    pendingUi.delete(response.id)
    clearTimeout(entry.timer)
    entry.resolve(response)
    return true
  }

  const rawAsk = createReviewAsk({
    send: (request: ExtensionUiRequest) =>
      deps.emitSidecarMessage({ type: 'extension_ui_request', request }),
    register: (id, timeoutMs, resolve, _reject) => {
      const timer = setTimeout(() => {
        fulfillVolatile({ id, cancelled: true })
      }, timeoutMs)
      pendingUi.set(id, { resolve, timer })
    },
    fulfill: fulfillVolatile,
    log: (level, text) => deps.log(level, text),
    emitPrompt: emitPromptEvent,
    defaultTimeoutMs: DURABLE_REVIEW_TIMEOUT_MS,
  })

  const ask: ReviewAsk = async (request, signal, conversationId) => {
    if (conversationId !== undefined && !request.context && deps.resolveGateContext) {
      const context = await deps.resolveGateContext(conversationId).catch(() => undefined)
      if (context) return rawAsk({ ...request, context }, signal, conversationId)
    }
    return rawAsk(request, signal, conversationId)
  }

  const admitAndEmitGate = (gate: PendingUiGateSummary): void => {
    durableGates.set(gate.gateId, gate)
    const withFallbackContext = (req: ExtensionUiRequest): ExtensionUiRequest =>
      req.context ? req : { ...req, context: { conversationId: gate.conversationId } }
    emitPromptEvent('start', gate.request, gate.conversationId)
    if (!deps.resolveGateContext || gate.request.context) {
      deps.emitSidecarMessage({
        type: 'extension_ui_request',
        request: withFallbackContext(gate.request),
      })
      return
    }
    void deps
      .resolveGateContext(gate.conversationId)
      .then((context) => {
        if (!durableGates.has(gate.gateId)) return
        const enriched: ExtensionUiRequest = context
          ? {
              ...gate.request,
              context: {
                ...context,
                conversationId: context.conversationId ?? gate.conversationId,
              },
            }
          : withFallbackContext(gate.request)
        deps.emitSidecarMessage({ type: 'extension_ui_request', request: enriched })
      })
      .catch(() => {
        if (!durableGates.has(gate.gateId)) return
        deps.emitSidecarMessage({
          type: 'extension_ui_request',
          request: withFallbackContext(gate.request),
        })
      })
  }

  return {
    ask,

    onDurableGateOpened(gate: PendingUiGateSummary): void {
      if (deps.isGateConversationAllowed) {
        const gen = openGeneration
        const token = Symbol()
        inFlightOpens.set(gate.gateId, token)
        void Promise.resolve()
          .then(() => deps.isGateConversationAllowed?.(gate.conversationId))
          .catch(() => false)
          .then((allowed) => {
            if (gen !== openGeneration || inFlightOpens.get(gate.gateId) !== token) return
            inFlightOpens.delete(gate.gateId)
            if (!allowed) return
            admitAndEmitGate(gate)
          })
        return
      }
      admitAndEmitGate(gate)
    },

    onDurableGateClosed(gate: PendingUiGateSummary): void {
      inFlightOpens.delete(gate.gateId)
      if (deps.isGateConversationAllowed && !durableGates.has(gate.gateId)) return
      durableGates.delete(gate.gateId)
      emitPromptEvent('end', gate.request, gate.conversationId)
    },

    bindDurableResolver(resolver: (response: ExtensionUiResponse) => Promise<boolean>): void {
      resolveDurable = resolver
    },

    getDurableGateConversationId(gateId: string): number | undefined {
      return durableGates.get(gateId)?.conversationId
    },

    resolve(response: ExtensionUiResponse): boolean {
      if (fulfillVolatile(response)) return true
      const isDurable = durableGates.has(response.id) || response.id.startsWith('gate:')
      if (isDurable && resolveDurable) {
        void resolveDurable(response).catch((error) => {
          deps.log(
            'error',
            `[durable] failed to deliver UI gate signal for ${response.id}: ${error instanceof Error ? error.message : String(error)}`
          )
        })
        return true
      }
      return false
    },

    async resolveAsync(response: ExtensionUiResponse): Promise<boolean> {
      if (fulfillVolatile(response)) return true
      const isDurable = durableGates.has(response.id) || response.id.startsWith('gate:')
      if (isDurable && resolveDurable) {
        try {
          return await resolveDurable(response)
        } catch (error) {
          deps.log(
            'error',
            `[durable] failed to deliver UI gate signal for ${response.id}: ${error instanceof Error ? error.message : String(error)}`
          )
          return false
        }
      }
      return false
    },

    cancelAll(): void {
      // Only cancel volatile in-memory asks on shutdown; durable parked gates stay persisted
      // in storage so they rehydrate cleanly when the app restarts.
      for (const [id, entry] of [...pendingUi]) {
        pendingUi.delete(id)
        clearTimeout(entry.timer)
        entry.resolve({ id, cancelled: true })
      }
      openGeneration += 1
      inFlightOpens.clear()
      durableGates.clear()
    },
  }
}
