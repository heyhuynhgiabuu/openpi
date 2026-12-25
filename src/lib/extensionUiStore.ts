import { createSignal, onSettled, untrack } from 'solid-js'
import {
  type ExtensionUiRequest,
  type ExtensionUiResponse,
  extensionUiRequestSchema,
} from './extensionUiTypes'
import { asUiPromptEvent } from './sessionEvents'

export type ConfirmExtensionUiRequest = Extract<ExtensionUiRequest, { method: 'confirm' }>
export type AskQuestionExtensionUiRequest = Extract<ExtensionUiRequest, { method: 'ask_question' }>

function isDurableGateId(id: string): boolean {
  return id.startsWith('gate:')
}

/**
 * Strictly disjoint partition between global modal (`ExtensionUiOverlay`) and inline
 * subagent surfaces (`SubagentBlockedBanner`, `SubagentInlineGateCard`, `SubagentInspectorRail`,
 * `RightPanelOverview`).
 *
 * Only `confirm` gates belonging to a subagent of the currently displayed root conversation
 * route inline. Welcome/Homescreen (`activeRootConversationId === null`), main-session gates,
 * non-active root sessions, direct subsession views, and non-`confirm` methods (`preapply_review`,
 * `select`, `input`, `editor`) always stay in the global modal so no gate is ever orphaned.
 */
export function isInlineSubagentGate(
  req: ExtensionUiRequest,
  activeRootConversationId: number | null
): req is ConfirmExtensionUiRequest {
  if (activeRootConversationId === null || req.method !== 'confirm') return false
  const ctx = req.context
  if (!ctx || ctx.rootConversationId === undefined) return false
  return (
    ctx.rootConversationId === activeRootConversationId &&
    ctx.conversationId !== activeRootConversationId
  )
}

/**
 * Strictly disjoint partition for docked `<AskQuestionDock>`: only `ask_question` prompts
 * matching the currently displayed conversation mount above its composer. `ExtensionUiOverlay`
 * suppresses all `ask_question` prompts so background sessions never hijack the active screen
 * or head-of-line block global modals.
 */
export function isDockedAskQuestion(
  req: ExtensionUiRequest,
  activeConversationId: number | null
): req is AskQuestionExtensionUiRequest {
  if (activeConversationId === null || req.method !== 'ask_question') return false
  return req.context?.conversationId === activeConversationId
}

export function dockedAskQuestionForConversation(
  requests: readonly ExtensionUiRequest[],
  activeConversationId: number | null
): AskQuestionExtensionUiRequest | null {
  for (const req of requests) {
    if (isDockedAskQuestion(req, activeConversationId)) return req
  }
  return null
}

/**
 * Single-source predicate shared by `ExtensionUiOverlay` and `ConversationWorkspace`.
 * When `sidePanelOpen && sidePanelExpanded`, `.main-panel-conversation` is hidden via
 * `display: none` (`shell.css`), so confirm gates fall back to the global modal.
 */
export function resolveDockedConfirmConversationId(
  activeRootConversationId: number | null,
  sidePanelOpen: boolean,
  sidePanelExpanded: boolean
): number | null {
  return sidePanelOpen && sidePanelExpanded ? null : activeRootConversationId
}

export type MobileSurface = 'inbox' | 'run' | 'diff' | 'preview'

export interface ExtensionOverlayPartition {
  readonly activeRootConversationId: number | null
  readonly dockedConfirmConversationId: number | null
  readonly suppressAllConfirmGates: boolean
}

/**
 * Single-source gate routing partition across desktop and mobile shells so every pending
 * `confirm` gate renders in exactly one visible surface (never 0 orphaned, never 2 duplicated).
 */
export function resolveExtensionOverlayPartition(input: {
  readonly isMobile: boolean
  readonly mobileSurface: MobileSurface
  readonly activeRootConversationId: number | null
  readonly sidePanelOpen: boolean
  readonly sidePanelExpanded: boolean
}): ExtensionOverlayPartition {
  if (!input.isMobile) {
    return {
      activeRootConversationId: input.activeRootConversationId,
      dockedConfirmConversationId: resolveDockedConfirmConversationId(
        input.activeRootConversationId,
        input.sidePanelOpen,
        input.sidePanelExpanded
      ),
      suppressAllConfirmGates: false,
    }
  }
  if (input.mobileSurface === 'inbox') {
    return {
      activeRootConversationId: null,
      dockedConfirmConversationId: null,
      suppressAllConfirmGates: true,
    }
  }
  if (input.mobileSurface === 'run') {
    return {
      activeRootConversationId: input.activeRootConversationId,
      dockedConfirmConversationId: input.activeRootConversationId,
      suppressAllConfirmGates: false,
    }
  }
  return {
    activeRootConversationId: null,
    dockedConfirmConversationId: null,
    suppressAllConfirmGates: false,
  }
}

/**
 * Strictly disjoint from `isInlineSubagentGate` (which requires `conversationId !== activeRoot`).
 * Only `confirm` gates for the currently visible docked conversation mount above its `<Composer>`.
 */
export function isDockedConfirmGate(
  req: ExtensionUiRequest,
  dockedConfirmConversationId: number | null
): req is ConfirmExtensionUiRequest {
  if (dockedConfirmConversationId === null || req.method !== 'confirm') return false
  return req.context?.conversationId === dockedConfirmConversationId
}

export function dockedConfirmGatesForConversation(
  requests: readonly ExtensionUiRequest[],
  dockedConfirmConversationId: number | null
): ConfirmExtensionUiRequest[] {
  return requests.filter((req): req is ConfirmExtensionUiRequest =>
    isDockedConfirmGate(req, dockedConfirmConversationId)
  )
}

const [queue, setQueue] = createSignal<ExtensionUiRequest[]>([])

let refCount = 0
let pendingClear = false
let unsubRequest: (() => void) | null = null
let unsubEvent: (() => void) | null = null

function removeById(id: string): void {
  setQueue((prev) => prev.filter((item) => item.id !== id))
}

function subscribeIpc(): void {
  if (typeof window === 'undefined' || !window.openpi) return
  unsubRequest =
    window.openpi.onExtensionUiRequest?.((raw) => {
      const parsed = extensionUiRequestSchema.safeParse(raw)
      if (!parsed.success) {
        console.warn('[openpi] extension_ui_request parse failed', parsed.error.flatten(), raw)
        return
      }
      setQueue((prev) =>
        prev.some((item) => item.id === parsed.data.id) ? prev : [...prev, parsed.data]
      )
    }) ?? null

  unsubEvent =
    window.openpi.onSessionEvent?.((event) => {
      const prompt = asUiPromptEvent(event)
      if (prompt?.type !== 'ui_prompt_end' || !prompt.id) return
      removeById(prompt.id)
    }) ?? null
}

function unsubscribeIpc(): void {
  unsubRequest?.()
  unsubRequest = null
  unsubEvent?.()
  unsubEvent = null
}

function acquireExtensionUiStore(): void {
  if (pendingClear) {
    pendingClear = false
    setQueue([])
  }
  refCount += 1
  if (refCount === 1) subscribeIpc()
}

function releaseExtensionUiStore(): void {
  refCount = Math.max(0, refCount - 1)
  if (refCount > 0) return
  // Cancel only volatile non-durable prompts when the last subscriber unmounts.
  // Durable `gate:*` approvals stay persisted in SQLite and replay on renderer reload.
  const current = untrack(queue)
  for (const item of current) {
    if (!isDurableGateId(item.id)) {
      void window.openpi?.resolveExtensionUi?.({ id: item.id, cancelled: true })
    }
  }
  unsubscribeIpc()
  pendingClear = true
  // Defer signal clear out of Solid 2.0 `onCleanup` (`solid2/no-reactive-write-in-cleanup`).
  queueMicrotask(() => {
    if (refCount === 0 && pendingClear) {
      pendingClear = false
      setQueue([])
    }
  })
}

export function pendingExtensionUiRequests(): readonly ExtensionUiRequest[] {
  return queue()
}

export function respondExtensionUiById(id: string, partial: Omit<ExtensionUiResponse, 'id'>): void {
  const payload: ExtensionUiResponse = { id, ...partial }
  void window.openpi?.resolveExtensionUi?.(payload)
  removeById(id)
}

export function dismissExtensionUiById(id: string): void {
  respondExtensionUiById(id, { cancelled: true })
}

export function useExtensionUiStore() {
  onSettled(() => {
    acquireExtensionUiStore()
    return () => releaseExtensionUiStore()
  })

  return {
    queue: pendingExtensionUiRequests,
    respondById: respondExtensionUiById,
    dismissById: dismissExtensionUiById,
  }
}

export function inlineSubagentGatesForRoot(
  requests: readonly ExtensionUiRequest[],
  activeRootConversationId: number | null
): ConfirmExtensionUiRequest[] {
  return requests.filter((req): req is ConfirmExtensionUiRequest =>
    isInlineSubagentGate(req, activeRootConversationId)
  )
}

export function blockedSubagentIdSet(gates: readonly ConfirmExtensionUiRequest[]): Set<number> {
  const ids = new Set<number>()
  for (const gate of gates) {
    const childId = gate.context?.conversationId
    if (childId !== undefined) ids.add(childId)
  }
  return ids
}

/** Synchronous reset helper for unit tests. */
export function resetExtensionUiStore(): void {
  unsubscribeIpc()
  refCount = 0
  pendingClear = false
  setQueue([])
}
