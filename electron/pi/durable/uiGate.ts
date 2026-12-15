import type { Context } from '@earendil-works/chord/context'
import {
  defineDoc,
  defineSignal,
  type ConversationId,
  type Harness,
  type HookApi,
  type SignalKey,
  type TaskId,
} from '@earendil-works/pi-durable'
import { arr, bool, num, obj, opt, str } from '@earendil-works/pi-schema'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import {
  decodeGateRecord,
  formatGateId,
  isGateTaskStale,
  stripTimeout,
  taskIdOf,
  toSignalPayload,
  type PendingUiGateRecord,
  type PendingUiGateSummary,
} from './uiGateRecords'

export { formatGateId, isGateTaskStale, type PendingUiGateRecord, type PendingUiGateSummary }

/**
 * Durable UI approval gate (`parkAtGate`): replaces volatile in-memory Promises + 10m timeouts
 * with `beforeTool` returning `{ sleep: { signals: [...] } }`, persisted gate metadata in
 * `PendingUiGatesDoc` (session-scoped), and typed signal wakeup via `UiGateResponseSignal`.
 */

export type GateSleep = {
  readonly until?: number
  readonly signals?: readonly SignalKey<unknown>[]
}

export const UiGateResponseSignal = defineSignal({
  name: 'openpi.ui_gate.response',
  version: 1,
  schema: obj({
    id: str(),
    cancelled: opt(bool()),
    confirmed: opt(bool()),
    value: opt(str()),
    approved: opt(arr(num())),
    remember: opt(bool()),
  }),
})

export type PendingUiGatesState = {
  gates: Record<string, PendingUiGateRecord>
}

export const PendingUiGatesDoc = defineDoc<PendingUiGatesState>({
  kind: 'openpi.ui_gates.pending',
  version: 1,
  scope: 'session',
  initial: () => ({ gates: {} }),
  checkpointWhen: () => false,
})

export interface DurableUiGateHookBridge {
  readDecision(
    api: HookApi,
    signalKey: string,
    context: Context
  ): Promise<ExtensionUiResponse | undefined>
  park(
    entry: {
      taskId: TaskId
      conversationId: ConversationId
      signalKey: string
      request: ExtensionUiRequest
    },
    context: Context
  ): Promise<{ sleep: GateSleep }>
}

export interface DurableUiGateController {
  readonly hookBridge: DurableUiGateHookBridge
  resolveGate(response: ExtensionUiResponse, ctx: Context): Promise<boolean>
  listPendingGates(ctx: Context): Promise<PendingUiGateSummary[]>
  rehydratePendingGates(ctx: Context): Promise<PendingUiGateSummary[]>
  /** Re-emit every live sleeping gate to UI/Remote (used on renderer reload & RemoteHost enable). */
  replayPendingGates(ctx: Context): Promise<PendingUiGateSummary[]>
  /** Prune non-sleeping gates (e.g. after `harness.abort`) and emit `onGateClosed` for removed ones. */
  prunePendingGates(ctx: Context): Promise<PendingUiGateSummary[]>
}

export function createDurableUiGateController(deps: {
  getHarness: () => Harness | null
  onGateOpened?: (gate: PendingUiGateSummary) => void
  onGateClosed?: (gate: PendingUiGateSummary) => void
}): DurableUiGateController {
  const emittedInProcess = new Map<string, PendingUiGateSummary>()

  async function pruneAndList(ctx: Context): Promise<PendingUiGateSummary[]> {
    const harness = deps.getHarness()
    if (!harness) return []
    const snapshot = await harness.snapshot(PendingUiGatesDoc, ctx)
    const records = Object.values(snapshot?.gates ?? {})
    if (records.length === 0) return []

    const stale: Array<{ gateId: string; taskId: number; summary: PendingUiGateSummary | null }> =
      []
    const active: PendingUiGateSummary[] = []
    for (const record of records) {
      const summary = decodeGateRecord(record)
      const task =
        Number.isSafeInteger(record.taskId) && record.taskId > 0
          ? await harness.getTask(taskIdOf(record.taskId), ctx)
          : undefined
      if (!summary || isGateTaskStale(task)) {
        stale.push({ gateId: record.gateId, taskId: record.taskId, summary })
        continue
      }
      active.push(summary)
    }

    if (stale.length > 0) {
      const pruned: Array<{ gateId: string; summary: PendingUiGateSummary | null }> = []
      await harness.commit(async (tx) => {
        // Re-check every candidate task inside the tx BEFORE mutating doc to avoid racing `park()`.
        const toDelete: Array<{ gateId: string; summary: PendingUiGateSummary | null }> = []
        for (const item of stale) {
          const fresh =
            Number.isSafeInteger(item.taskId) && item.taskId > 0
              ? await tx.task(taskIdOf(item.taskId))
              : undefined
          if (!item.summary || isGateTaskStale(fresh)) toDelete.push(item)
        }
        if (toDelete.length === 0) return
        const doc = await tx.doc(PendingUiGatesDoc)
        for (const item of toDelete) {
          if (Object.hasOwn(doc.gates, item.gateId)) {
            delete doc.gates[item.gateId]
            pruned.push(item)
          }
        }
      }, ctx)
      for (const item of pruned) {
        const prev = emittedInProcess.get(item.gateId) ?? item.summary
        emittedInProcess.delete(item.gateId)
        if (prev) deps.onGateClosed?.(prev)
      }
    }

    return active.sort((a, b) => a.createdAt - b.createdAt)
  }

  const hookBridge: DurableUiGateHookBridge = {
    async readDecision(api, signalKey, context): Promise<ExtensionUiResponse | undefined> {
      const sig = await api.readSignal(UiGateResponseSignal, signalKey, context)
      return sig?.kind === 'value' ? sig.value : undefined
    },

    async park(entry, context): Promise<{ sleep: GateSleep }> {
      const gateId = formatGateId(entry.taskId, entry.signalKey)
      const stampedRequest = stripTimeout(entry.request, gateId)
      const record: PendingUiGateRecord = {
        gateId,
        taskId: Number(entry.taskId),
        conversationId: Number(entry.conversationId),
        signalKey: entry.signalKey,
        requestJson: JSON.stringify(stampedRequest),
        createdAt: Date.now(),
      }
      const harness = deps.getHarness()
      if (harness) {
        // Skip redundant commit when `beforeTool` reruns on registry changes (e.g. MCP connect).
        const snap = await harness.snapshot(PendingUiGatesDoc, context)
        if (!snap || !Object.hasOwn(snap.gates, gateId)) {
          await harness.commit(async (tx) => {
            const doc = await tx.doc(PendingUiGatesDoc)
            if (!Object.hasOwn(doc.gates, gateId)) doc.gates[gateId] = record
          }, context)
        }
      }
      if (!emittedInProcess.has(gateId)) {
        const summary: PendingUiGateSummary = {
          gateId,
          taskId: record.taskId,
          conversationId: record.conversationId,
          signalKey: record.signalKey,
          request: stampedRequest,
          createdAt: record.createdAt,
        }
        emittedInProcess.set(gateId, summary)
        deps.onGateOpened?.(summary)
      }
      return { sleep: { signals: [UiGateResponseSignal.key(entry.signalKey)] } }
    },
  }

  return {
    hookBridge,

    async resolveGate(response: ExtensionUiResponse, ctx: Context): Promise<boolean> {
      const harness = deps.getHarness()
      if (!harness) return false

      let closedSummary: PendingUiGateSummary | null = null
      const delivered = await harness.commit(async (tx) => {
        const doc = await tx.doc(PendingUiGatesDoc)
        // Require the gate to be tracked in PendingUiGatesDoc so callers cannot signal arbitrary tasks.
        const stored = Object.hasOwn(doc.gates, response.id) ? doc.gates[response.id] : undefined
        if (!stored) return false

        const result = await tx.signal(
          taskIdOf(stored.taskId),
          UiGateResponseSignal,
          stored.signalKey,
          toSignalPayload(response)
        )
        closedSummary = decodeGateRecord(stored)
        delete doc.gates[response.id]
        return result === 'delivered' || result === 'duplicate'
      }, ctx)

      emittedInProcess.delete(response.id)
      if (closedSummary) deps.onGateClosed?.(closedSummary)
      // Ensure scheduling is enabled even when approving a rehydrated gate before openConversation().
      if (delivered) harness.resume()
      return delivered
    },

    listPendingGates: (ctx) => pruneAndList(ctx),
    prunePendingGates: (ctx) => pruneAndList(ctx),

    async rehydratePendingGates(ctx: Context): Promise<PendingUiGateSummary[]> {
      const active = await pruneAndList(ctx)
      for (const gate of active) {
        if (!emittedInProcess.has(gate.gateId)) {
          emittedInProcess.set(gate.gateId, gate)
          deps.onGateOpened?.(gate)
        }
      }
      return active
    },

    async replayPendingGates(ctx: Context): Promise<PendingUiGateSummary[]> {
      const active = await pruneAndList(ctx)
      for (const gate of active) {
        emittedInProcess.set(gate.gateId, gate)
        deps.onGateOpened?.(gate)
      }
      return active
    },
  }
}
