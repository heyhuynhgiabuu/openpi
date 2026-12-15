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
import * as rec from './uiGateRecords'
import type { PendingUiGateRecord, PendingUiGateSummary } from './uiGateRecords'
import { grantMetaKey, type PolicyGrantMeta } from './policyDoc'

export { type PendingUiGateRecord, type PendingUiGateSummary }
export const { formatGateId, isGateTaskStale } = rec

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
    rememberScope: opt(str()),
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
      grantMeta?: PolicyGrantMeta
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
  onGrantConversation?: (conversationId: number, grant: PolicyGrantMeta) => Promise<void> | void
  onGrantAlways?: (grant: PolicyGrantMeta) => Promise<void> | void
  onSkipPreApplyTurn?: (conversationId: number) => Promise<void> | void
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
      const summary = rec.decodeGateRecord(record)
      const task =
        Number.isSafeInteger(record.taskId) && record.taskId > 0
          ? await harness.getTask(rec.taskIdOf(record.taskId), ctx)
          : undefined
      if (!summary || rec.isGateTaskStale(task)) {
        stale.push({ gateId: record.gateId, taskId: record.taskId, summary })
        continue
      }
      active.push(summary)
    }

    if (stale.length > 0) {
      const pruned: typeof stale = []
      await harness.commit(async (tx) => {
        // Re-check every candidate task inside the tx BEFORE mutating doc to avoid racing `park()`.
        const toDelete: typeof stale = []
        for (const item of stale) {
          const fresh =
            Number.isSafeInteger(item.taskId) && item.taskId > 0
              ? await tx.task(rec.taskIdOf(item.taskId))
              : undefined
          if (!item.summary || rec.isGateTaskStale(fresh)) toDelete.push(item)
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
      return sig?.kind === 'value' ? rec.decodeSignalResponse(sig.value) : undefined
    },

    async park(entry, context): Promise<{ sleep: GateSleep }> {
      const gateId = rec.formatGateId(entry.taskId, entry.signalKey)
      const stampedRequest = rec.stripTimeout(entry.request, gateId)
      const record: PendingUiGateRecord = {
        gateId,
        taskId: Number(entry.taskId),
        conversationId: Number(entry.conversationId),
        signalKey: entry.signalKey,
        requestJson: JSON.stringify(stampedRequest),
        createdAt: Date.now(),
      }
      if (entry.grantMeta) record.grantMetaJson = JSON.stringify(entry.grantMeta)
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

      const snap = await harness.snapshot(PendingUiGatesDoc, ctx)
      const preview =
        snap && Object.hasOwn(snap.gates, response.id) ? snap.gates[response.id] : undefined
      if (!preview) return false

      const previewSummary = rec.decodeGateRecord(preview)
      const previewGrant = rec.decodeGrantMeta(preview.grantMetaJson)
      const approvedConfirm = response.cancelled !== true && response.confirmed === true
      const promoteScope =
        approvedConfirm &&
        previewGrant &&
        rec.isRememberScopeAllowed(previewSummary, response.rememberScope)
          ? response.rememberScope
          : null

      // Persist grants & turn-skip BEFORE signaling Gate 1 so the woken tool/next call sees them immediately.
      if (promoteScope === 'conversation' && previewGrant) {
        await deps.onGrantConversation?.(preview.conversationId, previewGrant)
      } else if (promoteScope === 'always' && previewGrant) {
        await deps.onGrantAlways?.(previewGrant)
      }
      if (
        previewSummary?.request.method === 'preapply_review' &&
        response.cancelled !== true &&
        response.remember === true &&
        (response.approved?.length ?? 0) > 0
      ) {
        await deps.onSkipPreApplyTurn?.(preview.conversationId)
      }

      const closedSummaries: PendingUiGateSummary[] = []
      const promotedKey = promoteScope && previewGrant ? grantMetaKey(previewGrant) : null
      let siblingsToWake: PendingUiGateRecord[] = []
      const delivered = await harness.commit(async (tx) => {
        const doc = await tx.doc(PendingUiGatesDoc)
        const stored = Object.hasOwn(doc.gates, response.id) ? doc.gates[response.id] : undefined
        if (!stored) return false
        const result = await tx.signal(
          rec.taskIdOf(stored.taskId),
          UiGateResponseSignal,
          stored.signalKey,
          rec.toSignalPayload(response)
        )
        const mainSummary = rec.decodeGateRecord(stored)
        if (mainSummary) closedSummaries.push(mainSummary)
        delete doc.gates[response.id]
        if (promotedKey && promoteScope) {
          siblingsToWake = rec.findMatchingSiblingGates(
            doc.gates,
            promotedKey,
            stored.conversationId,
            promoteScope,
            grantMetaKey
          )
        }
        return result === 'delivered' || result === 'duplicate'
      }, ctx)

      // Signal each sibling in its own tx (pi-durable forbids Tx.signal reads after a write).
      for (const sibling of siblingsToWake) {
        await harness.commit(async (tx) => {
          const doc = await tx.doc(PendingUiGatesDoc)
          if (!Object.hasOwn(doc.gates, sibling.gateId)) return
          await tx.signal(
            rec.taskIdOf(sibling.taskId),
            UiGateResponseSignal,
            sibling.signalKey,
            rec.toSignalPayload({ id: sibling.gateId, confirmed: true })
          )
          const summary = rec.decodeGateRecord(sibling)
          if (summary) closedSummaries.push(summary)
          delete doc.gates[sibling.gateId]
        }, ctx)
      }

      for (const summary of closedSummaries) {
        emittedInProcess.delete(summary.gateId)
        deps.onGateClosed?.(summary)
      }
      if (delivered) harness.resume()
      return delivered
    },

    listPendingGates: (ctx) => pruneAndList(ctx),
    prunePendingGates: (ctx) => pruneAndList(ctx),
    rehydratePendingGates: (ctx) => emitActiveGates(ctx, false),
    replayPendingGates: (ctx) => emitActiveGates(ctx, true),
  }

  async function emitActiveGates(ctx: Context, force: boolean): Promise<PendingUiGateSummary[]> {
    const active = await pruneAndList(ctx)
    for (const gate of active) {
      if (force || !emittedInProcess.has(gate.gateId)) {
        emittedInProcess.set(gate.gateId, gate)
        deps.onGateOpened?.(gate)
      }
    }
    return active
  }
}
