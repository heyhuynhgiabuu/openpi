/**
 * remote/extensionUiBridge — the registry hop for extension UI prompts.
 *
 * Bridgeable prompts: `confirm`, the structured `preapply_review`, and
 * `ctx.ui.input` calls carrying the preapply review marker (the app already
 * detects that marker in extensionUiTypes.ts — same coupling, not new).
 * Other methods (plain inputs, selects, editor) pass through untouched.
 * Note: the sidecar's RPC context converts marked inputs to structured
 * `preapply_review` requests before they reach main, so the marked-input
 * branch is protocol-level defense — the sidecar contract permits the raw
 * shape, but the shipped extension never sends it.
 *
 * One pending promise, two resolvers, first settle wins: if the desktop
 * renderer answers first, its response is relayed verbatim and the gate is
 * tombstoned (remote replay → 409). If a paired device answers first, the
 * remote decision is relayed to the sidecar immediately and the renderer's
 * stale answer is dropped. Pi dismisses the renderer dialog on
 * `ui_prompt_end`, so the stale modal cleans itself up.
 */

import {
  encodeAskQuestionResponse,
  type AskQuestionResponsePayload,
} from '../../src/lib/askQuestionTypes'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import { PREAPPLY_REVIEW_MARKER, preapplyReviewSchema } from '../../src/lib/extensionUiTypes'
import type { GateAttribution, GateKind, OpenedGate } from './gates'

export type ExtensionUiRelay = (response: ExtensionUiResponse) => void

interface PendingBridge {
  request: ExtensionUiRequest
  gate: OpenedGate
  relay: ExtensionUiRelay
  settle: (approved: boolean) => boolean
  withdraw: (gate: OpenedGate) => boolean
  settledBy: 'renderer' | 'remote' | null
}

const pending = new Map<string, PendingBridge>()
/** Recently settled ids (both winners) — stale duplicate answers drop here. */
const settledIds = new Map<string, 'renderer' | 'remote'>()

/** Hunk count of a bridgeable payload, for approve-all semantics. */
function hunkCount(request: ExtensionUiRequest): number | null {
  const review =
    request.method === 'preapply_review'
      ? request.review
      : request.method === 'input' && request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER)
        ? parseMarkedReview(request.placeholder)
        : null
  return review && Array.isArray(review.hunks) ? review.hunks.length : null
}

function parseMarkedReview(placeholder: string) {
  try {
    const parsed = preapplyReviewSchema.safeParse(
      JSON.parse(placeholder.slice(PREAPPLY_REVIEW_MARKER.length))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function gatePayload(request: ExtensionUiRequest): unknown | undefined {
  if (request.method === 'preapply_review') return request.review
  if (request.method === 'ask_question') {
    return { kind: 'ask_question', questions: request.questions }
  }
  if (request.method === 'input' && request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER)) {
    return parseMarkedReview(request.placeholder) ?? undefined
  }
  return undefined
}

/** True when the remote hop can represent this prompt as a gate. */
function isBridgeable(request: ExtensionUiRequest): boolean {
  return (
    request.method === 'confirm' ||
    request.method === 'preapply_review' ||
    request.method === 'ask_question' ||
    (request.method === 'input' && request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER) === true)
  )
}

/**
 * Opens a gate for a bridgeable prompt. Returns true when bridged — the
 * caller still forwards the request to the renderer either way. `relay` is
 * held until exactly one side settles the gate.
 */
function isDurableGateId(id: string): boolean {
  return id.startsWith('gate:')
}

export function interceptExtensionUi(input: {
  request: ExtensionUiRequest
  openGate: (gate: {
    kind?: GateKind
    title: string
    summary: string
    attribution?: GateAttribution
    payload?: unknown
    ttlMs: number | null
  }) => OpenedGate | null
  /** Desktop-side settlement via the registry; false when remote won first. */
  settle: (gate: OpenedGate, approved: boolean) => boolean
  /** Withdraw the gate when the originating prompt ends without a decision. */
  withdraw: (gate: OpenedGate) => boolean
  relay: ExtensionUiRelay
}): boolean {
  const { request, relay } = input
  if (pending.has(request.id) || !isBridgeable(request)) return false

  const durable = isDurableGateId(request.id)
  const ttlMs = durable ? null : (request.timeout ?? 10 * 60_000)
  let summary = ''
  if (request.method === 'confirm') {
    summary = request.message ?? ''
  } else if (request.method === 'preapply_review') {
    summary = request.review.summary
  } else if (request.method === 'ask_question') {
    summary =
      request.questions.length === 1
        ? '1 question — awaiting answer'
        : `${request.questions.length} questions — awaiting answer`
  } else if (
    request.method === 'input' &&
    request.placeholder?.startsWith(PREAPPLY_REVIEW_MARKER)
  ) {
    const parsed = parseMarkedReview(request.placeholder)
    summary = typeof parsed?.summary === 'string' ? parsed.summary : ''
  }

  const ctx = request.context
  let attribution: GateAttribution | undefined
  if (ctx) {
    const next: GateAttribution = {}
    if (ctx.workspaceName) next.workspaceName = ctx.workspaceName
    if (ctx.sessionTitle) next.sessionTitle = ctx.sessionTitle
    if (ctx.subagentName) next.subagentName = ctx.subagentName
    if (next.workspaceName || next.sessionTitle || next.subagentName) attribution = next
  }

  const gateInput: Parameters<typeof input.openGate>[0] = {
    title: request.title,
    summary: summary.slice(0, 500),
    payload: gatePayload(request),
    ttlMs,
  }
  if (request.method === 'ask_question') gateInput.kind = 'input'
  if (attribution) gateInput.attribution = attribution
  const gate = input.openGate(gateInput)
  if (!gate) return false

  const entry: PendingBridge = {
    request,
    gate,
    relay,
    settle: (approved) => input.settle(gate, approved),
    withdraw: input.withdraw,
    settledBy: null,
  }
  pending.set(request.id, entry)
  void gate.wait().then((outcome) => {
    // Renderer won the race: its answer was already relayed verbatim.
    if (entry.settledBy !== null) return
    entry.settledBy = 'remote'
    forget(request.id, 'remote')
    // Never relay synthetic expiry/withdrawal as denial into a durable parked gate.
    if (durable && 'expired' in outcome) return
    relay(remoteResponseFor(request, outcome))
  })
  return true
}

export type RendererResolve = 'relay' | 'drop'

/**
 * Called from RESOLVE_EXTENSION_UI before relaying. 'relay' = the desktop
 * answer won (settle the gate, relay verbatim); 'drop' = remote already
 * answered and the sidecar must not see a second response for the id.
 */
export function resolveFromRenderer(response: ExtensionUiResponse): RendererResolve {
  const entry = pending.get(response.id)
  if (!entry) return settledIds.has(response.id) ? 'drop' : 'relay'
  if (entry.settledBy !== null) return 'drop'

  entry.settledBy = 'renderer'
  forget(response.id, 'renderer')
  const approved = response.cancelled
    ? false
    : response.confirmed === true ||
      response.value !== undefined ||
      (response.approved?.length ?? 0) > 0
  entry.settle(approved)
  return 'relay'
}

/** Pending ids (diagnostics/tests). */
export function pendingIds(): string[] {
  return [...pending.keys()]
}

/** Drops all pending bridges and markers (diagnostics/tests). */
export function clearPending(): void {
  pending.clear()
  settledIds.clear()
}

/** Drops durable `gate:*` bridges on RemoteHost disable so re-enable can replay them fresh. */
export function clearDurablePending(): void {
  for (const id of [...pending.keys()]) {
    if (isDurableGateId(id)) pending.delete(id)
  }
  for (const id of [...settledIds.keys()]) {
    if (isDurableGateId(id)) settledIds.delete(id)
  }
}

/**
 * The prompt behind a bridged gate ended (ui_prompt_end carries the request
 * id). Withdraw its gate — if nobody answered, wait() resolves cancelled and
 * the sidecar learns promptly instead of hanging to the full TTL.
 */
export function withdrawFromPromptEnd(promptId: string): boolean {
  const entry = pending.get(promptId)
  if (!entry || entry.settledBy !== null) return false

  // Claim before invoking the registry. This makes the invariant local even if
  // a registry listener re-enters the renderer resolver synchronously.
  entry.settledBy = 'remote'
  if (!entry.withdraw(entry.gate)) {
    entry.settledBy = null
    return false
  }
  forget(promptId, 'remote')
  if (!isDurableGateId(promptId)) {
    entry.relay(remoteResponseFor(entry.request, { expired: true }))
  }
  return true
}

/** Removes a live entry and remembers its winner, bounded like tombstones. */
function forget(id: string, winner: 'renderer' | 'remote'): void {
  pending.delete(id)
  settledIds.set(id, winner)
  while (settledIds.size > 128) {
    const oldest = settledIds.keys().next().value
    if (oldest === undefined) break
    settledIds.delete(oldest)
  }
}

/** Remote outcome → the extension response shape for this request's method. */
function remoteResponseFor(
  request: ExtensionUiRequest,
  outcome:
    | {
        approved: boolean
        approvedIndexes?: number[]
        askAnswers?: AskQuestionResponsePayload
        via: string
      }
    | { expired: true }
): ExtensionUiResponse {
  if ('expired' in outcome) return { id: request.id, cancelled: true }

  if (request.method === 'ask_question') {
    if (!outcome.approved || !outcome.askAnswers) return { id: request.id, cancelled: true }
    return { id: request.id, value: encodeAskQuestionResponse(outcome.askAnswers) }
  }

  const count = hunkCount(request)
  const approvedIndexes =
    outcome.approvedIndexes ??
    (outcome.approved && count !== null ? Array.from({ length: count }, (_, i) => i) : undefined)

  if (request.method === 'confirm') {
    const resp: ExtensionUiResponse = { id: request.id, confirmed: outcome.approved }
    if (request.rememberOptions?.length) resp.rememberScope = 'once'
    return resp
  }
  if (request.method === 'preapply_review') {
    return { id: request.id, approved: approvedIndexes ?? [], remember: false }
  }
  // Marked input: the extension parses the value string.
  return {
    id: request.id,
    value: JSON.stringify({ approved: approvedIndexes ?? [], remember: false }),
  }
}
