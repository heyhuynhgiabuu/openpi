import { z } from 'zod'
import type { TaskId } from '@earendil-works/pi-durable'
import {
  extensionUiRequestSchema,
  type ExtensionUiRequest,
  type ExtensionUiResponse,
} from '../../../src/lib/extensionUiTypes'
import { permissionScopeSchema } from '../../../src/lib/permissionTypes'
import type { PolicyGrantMeta } from './policyDoc'

const policyGrantMetaSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('origin'), origin: z.string().min(1), scope: permissionScopeSchema }),
  z.object({ kind: z.literal('web_host'), host: z.string().min(1), scope: permissionScopeSchema }),
  z.object({
    kind: z.literal('mcp_tool'),
    toolName: z.string().min(1),
    scope: permissionScopeSchema,
  }),
  z.object({ kind: z.literal('file_read'), path: z.string().min(1), scope: permissionScopeSchema }),
  z.object({
    kind: z.literal('file_write'),
    path: z.string().min(1),
    scope: permissionScopeSchema,
  }),
])

export type PendingUiGateRecord = {
  gateId: string
  taskId: number
  conversationId: number
  signalKey: string
  requestJson: string
  grantMetaJson?: string
  skipPreApplyEligible?: boolean
  createdAt: number
}

export function decodeGrantMeta(raw: string | undefined): PolicyGrantMeta | null {
  if (!raw) return null
  try {
    const parsed = policyGrantMetaSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export interface PendingUiGateSummary {
  gateId: string
  taskId: number
  conversationId: number
  signalKey: string
  request: ExtensionUiRequest
  createdAt: number
}

export function formatGateId(taskId: TaskId, signalKey: string): string {
  return `gate:${Number(taskId)}:${signalKey}`
}

export function taskIdOf(id: number): TaskId {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`Invalid durable task ID: ${id}`)
  }
  // SAFETY: branded numeric ID validated as a positive safe integer above.
  return id as TaskId
}

export function decodeGateRecord(record: PendingUiGateRecord): PendingUiGateSummary | null {
  try {
    const parsed = extensionUiRequestSchema.safeParse(JSON.parse(record.requestJson))
    if (!parsed.success) return null
    return {
      gateId: record.gateId,
      taskId: record.taskId,
      conversationId: record.conversationId,
      signalKey: record.signalKey,
      request: parsed.data,
      createdAt: record.createdAt,
    }
  } catch {
    return null
  }
}

export function toSignalPayload(response: ExtensionUiResponse) {
  const payload: {
    id: string
    cancelled?: boolean
    confirmed?: boolean
    value?: string
    approved?: number[]
    remember?: boolean
    rememberScope?: string
  } = { id: response.id }
  if (response.cancelled !== undefined) payload.cancelled = response.cancelled
  if (response.confirmed !== undefined) payload.confirmed = response.confirmed
  if (response.value !== undefined) payload.value = response.value
  if (response.approved !== undefined) payload.approved = [...response.approved]
  if (response.remember !== undefined) payload.remember = response.remember
  if (response.rememberScope !== undefined) payload.rememberScope = response.rememberScope
  return payload
}

export function decodeSignalResponse(v: {
  id: string
  cancelled?: boolean
  confirmed?: boolean
  value?: string
  approved?: number[]
  remember?: boolean
  rememberScope?: string
}): ExtensionUiResponse {
  const scope =
    v.rememberScope === 'once' || v.rememberScope === 'conversation' || v.rememberScope === 'always'
      ? v.rememberScope
      : undefined
  const response: ExtensionUiResponse = { id: v.id }
  if (v.cancelled !== undefined) response.cancelled = v.cancelled
  if (v.confirmed !== undefined) response.confirmed = v.confirmed
  if (v.value !== undefined) response.value = v.value
  if (v.approved !== undefined) response.approved = v.approved
  if (v.remember !== undefined) response.remember = v.remember
  if (scope !== undefined) response.rememberScope = scope
  return response
}

/** Verify `scope` was actually offered on the gate's `rememberOptions` (prevents IPC scope forgery). */
export function isRememberScopeAllowed(
  summary: PendingUiGateSummary | null,
  scope: ExtensionUiResponse['rememberScope']
): scope is 'conversation' | 'always' {
  if (scope !== 'conversation' && scope !== 'always') return false
  if (summary?.request.method !== 'confirm') return false
  return summary.request.rememberOptions?.some((opt) => opt.scope === scope) === true
}

/**
 * Verify a `preapply_review` response carries `remember: true` AND valid in-range hunk indices
 * (prevents invalid indices like `[999]` from setting `skipPreApplyReview` or waking siblings).
 */
export function isValidPreApplySkipTrigger(
  summary: PendingUiGateSummary | null,
  response: ExtensionUiResponse
): boolean {
  if (summary?.request.method !== 'preapply_review') return false
  if (response.cancelled === true || response.remember !== true) return false
  if (!Array.isArray(response.approved) || response.approved.length === 0) return false
  const hunkCount = summary.request.review.hunks.length
  return response.approved.every(
    (index) => Number.isInteger(index) && index >= 0 && index < hunkCount
  )
}

/** Return plain-copied sibling pending gate records matching a newly promoted grant key. */
export function findMatchingSiblingGates(
  gates: Record<string, PendingUiGateRecord>,
  promotedKey: string,
  targetConvId: number,
  scope: 'conversation' | 'always',
  keyOf: (grant: PolicyGrantMeta) => string
): PendingUiGateRecord[] {
  const matches: PendingUiGateRecord[] = []
  for (const sibling of Object.values(gates)) {
    if (scope === 'conversation' && sibling.conversationId !== targetConvId) continue
    const grant = decodeGrantMeta(sibling.grantMetaJson)
    if (grant && keyOf(grant) === promotedKey) {
      matches.push({
        gateId: sibling.gateId,
        taskId: sibling.taskId,
        conversationId: sibling.conversationId,
        signalKey: sibling.signalKey,
        requestJson: sibling.requestJson,
        createdAt: sibling.createdAt,
      })
    }
  }
  return matches
}

/** Return plain-copied sibling `review:*` gates eligible for same-turn skip auto-approval. */
export function findEligiblePreApplySiblingGates(
  gates: Record<string, PendingUiGateRecord>,
  targetConvId: number
): PendingUiGateRecord[] {
  const matches: PendingUiGateRecord[] = []
  for (const sibling of Object.values(gates)) {
    if (sibling.conversationId !== targetConvId) continue
    if (sibling.skipPreApplyEligible !== true) continue
    if (!sibling.signalKey.startsWith('review:')) continue
    matches.push({
      gateId: sibling.gateId,
      taskId: sibling.taskId,
      conversationId: sibling.conversationId,
      signalKey: sibling.signalKey,
      requestJson: sibling.requestJson,
      skipPreApplyEligible: true,
      createdAt: sibling.createdAt,
    })
  }
  return matches
}

/**
 * Build the exact signal answer needed to auto-approve an eligible sibling `review:*` gate.
 * `preapply_review` requires `approved: [0..hunks-1]` (`editVerdict`/`writeVerdict`);
 * fallback `confirm` review gates require `confirmed: true`. Returns `null` on unknown methods.
 */
export function buildPreApplyAutoApproveResponse(
  record: PendingUiGateRecord
): ExtensionUiResponse | null {
  const summary = decodeGateRecord(record)
  if (!summary) return null
  if (summary.request.method === 'preapply_review') {
    return {
      id: record.gateId,
      approved: summary.request.review.hunks.map((_, idx) => idx),
    }
  }
  if (summary.request.method === 'confirm') {
    return { id: record.gateId, confirmed: true }
  }
  return null
}

export function stripTimeout(request: ExtensionUiRequest, gateId: string): ExtensionUiRequest {
  const copy = { ...request, id: gateId }
  delete copy.timeout
  return copy
}

const toolCheckpointSchema = z.object({
  phase: z.string().optional(),
  wake: z.unknown().optional(),
})

function checkpointInfo(task: { state: { status: string; checkpoint?: unknown } }) {
  const parsed = toolCheckpointSchema.safeParse(task.state.checkpoint)
  return parsed.success ? parsed.data : {}
}

/**
 * Only treat a gate task as stale when missing, terminal, aborting, or running past its park point.
 * - `beforeTool` gates (`!signalKey?.startsWith('ask:')`) stay valid only while `sleeping` or
 *   `running` in `'call'`.
 * - Tool-body `ask:` gates stay valid while `sleeping`, or in `running`/`pending` during `'parked'`
 *   or pre-wake `'execute'` (covering the window between `park()` and `ToolTask`'s sleep commit).
 */
export function isGateTaskStale(
  task: { state: { status: string; checkpoint?: unknown }; abortRequested?: boolean } | undefined,
  signalKey?: string
): boolean {
  if (!task) return true
  if (task.state.status === 'terminal' || task.abortRequested) return true
  if (task.state.status === 'sleeping') return false
  const { phase, wake } = checkpointInfo(task)
  if (signalKey?.startsWith('ask:')) {
    const activeStatus = task.state.status === 'running' || task.state.status === 'pending'
    if (!activeStatus) return true
    return !(phase === 'parked' || (phase === 'execute' && wake === undefined))
  }
  return task.state.status !== 'running' || phase !== 'call'
}
