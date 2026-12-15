import type { TaskId } from '@earendil-works/pi-durable'
import {
  extensionUiRequestSchema,
  type ExtensionUiRequest,
  type ExtensionUiResponse,
} from '../../../src/lib/extensionUiTypes'

export type PendingUiGateRecord = {
  gateId: string
  taskId: number
  conversationId: number
  signalKey: string
  requestJson: string
  createdAt: number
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
  } = { id: response.id }
  if (response.cancelled !== undefined) payload.cancelled = response.cancelled
  if (response.confirmed !== undefined) payload.confirmed = response.confirmed
  if (response.value !== undefined) payload.value = response.value
  if (response.approved !== undefined) payload.approved = [...response.approved]
  if (response.remember !== undefined) payload.remember = response.remember
  return payload
}

export function stripTimeout(request: ExtensionUiRequest, gateId: string): ExtensionUiRequest {
  const copy = { ...request, id: gateId }
  delete copy.timeout
  return copy
}

function checkpointPhase(task: { state: { status: string; checkpoint?: unknown } }): unknown {
  if (task.state.status !== 'running') return undefined
  const cp = task.state.checkpoint
  return cp !== null && typeof cp === 'object' && 'phase' in cp
    ? (cp as { phase?: unknown }).phase
    : undefined
}

/**
 * Only treat a gate task as stale when missing, terminal, aborting, or running outside `'call'`.
 * Preserves gates briefly in `'running'`/`'call'` between `park()` and `parkAtGate()`, or during
 * `#wakeGate` re-evaluation on registry changes (e.g. MCP server connect).
 */
export function isGateTaskStale(
  task: { state: { status: string; checkpoint?: unknown }; abortRequested?: boolean } | undefined
): boolean {
  if (!task) return true
  if (task.state.status === 'terminal' || task.abortRequested) return true
  if (task.state.status === 'sleeping') return false
  return checkpointPhase(task) !== 'call'
}
