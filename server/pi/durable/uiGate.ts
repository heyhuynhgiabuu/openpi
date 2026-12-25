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
import { collectSiblingWakes, wakeSiblingGates, type SiblingWakeEntry } from './uiGateWake'
import { grantMetaKey, type PolicyGrantMeta } from './policyDoc'

export { type PendingUiGateRecord, type PendingUiGateSummary }
export const { formatGateId, isGateTaskStale } = rec

export type GateSleep = {
  readonly until?: number
  readonly signals?: readonly SignalKey<unknown>[]
}

export const UiGateResponseSignal = defineSignal({
  name: 'coca.ui_gate.response',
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
  kind: 'coca.ui_gates.pending',
  version: 1,
  scope: 'session',
  initial: () => ({ gates: {} }),
  checkpointWhen: () => false,
})

export interface DurableUiGateHookBridge {
  readDecision(
    api: Pick<HookApi, 'readSignal'>,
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
      skipPreApplyEligible?: boolean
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
  /** Prune non-sleeping gates and emit `onGateClosed` for removed ones. */
  prunePendingGates(ctx: Context): Promise<PendingUiGateSummary[]>
}
export function createDurableUiGateController(deps: {
  getHarness: () => Harness | null
  isGateConversationAllowed?: (conversationId: number) => boolean | Promise<boolean>
  onGateOpened?: (gate: PendingUiGateSummary) => void
  onGateClosed?: (gate: PendingUiGateSummary) => void
  onGrantConversation?: (conversationId: number, grant: PolicyGrantMeta) => Promise<void> | void
  onGrantAlways?: (grant: PolicyGrantMeta) => Promise<void> | void
  onSkipPreApplyTurn?: (conversationId: number) => Promise<void> | void
}): DurableUiGateController {
  const emittedInProcess = new Map<string, PendingUiGateSummary>()
  const isAllowed = async (id: number): Promise<boolean> => {
    if (!deps.isGateConversationAllowed) return true
    try {
      return Boolean(await deps.isGateConversationAllowed(id))
    } catch {
      return false
    }
  }
  async function pruneAndList(ctx: Context): Promise<PendingUiGateSummary[]> {
    const harness = deps.getHarness()
    if (!harness) return []
    const snapshot = await harness.snapshot(PendingUiGatesDoc, ctx)
    const records = Object.values(snapshot?.gates ?? {})
    if (records.length === 0) return []

    const stale: Array<{ record: PendingUiGateRecord; summary: PendingUiGateSummary | null }> = []
    const active: PendingUiGateSummary[] = []
    for (const record of records) {
      const summary = rec.decodeGateRecord(record)
      const task =
        Number.isSafeInteger(record.taskId) && record.taskId > 0
          ? await harness.getTask(rec.taskIdOf(record.taskId), ctx)
          : undefined
      if (!summary || rec.isGateTaskStale(task, record.signalKey)) stale.push({ record, summary })
      else active.push(summary)
    }

    if (stale.length > 0) {
      const pruned: typeof stale = []
      await harness.commit(async (tx) => {
        // Re-check every candidate task inside the tx BEFORE mutating doc to avoid racing `park()`.
        const toDelete: typeof stale = []
        for (const item of stale) {
          const { taskId, signalKey } = item.record
          const fresh =
            Number.isSafeInteger(taskId) && taskId > 0
              ? await tx.task(rec.taskIdOf(taskId))
              : undefined
          if (!item.summary || rec.isGateTaskStale(fresh, signalKey)) toDelete.push(item)
        }
        if (toDelete.length === 0) return
        const doc = await tx.doc(PendingUiGatesDoc)
        for (const item of toDelete) {
          if (Object.hasOwn(doc.gates, item.record.gateId)) {
            delete doc.gates[item.record.gateId]
            pruned.push(item)
          }
        }
      }, ctx)
      for (const item of pruned) {
        const prev = emittedInProcess.get(item.record.gateId) ?? item.summary
        emittedInProcess.delete(item.record.gateId)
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
      if (entry.skipPreApplyEligible) record.skipPreApplyEligible = true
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
      if (!preview || !(await isAllowed(preview.conversationId))) return false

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
      const skipPreApplyTurn = rec.isValidPreApplySkipTrigger(previewSummary, response)
      if (skipPreApplyTurn) {
        await deps.onSkipPreApplyTurn?.(preview.conversationId)
      }

      const promotedKey = promoteScope && previewGrant ? grantMetaKey(previewGrant) : null
      const outcome = await harness.commit(async (tx) => {
        const doc = await tx.doc(PendingUiGatesDoc)
        const stored = Object.hasOwn(doc.gates, response.id) ? doc.gates[response.id] : undefined
        if (!stored)
          return { delivered: false, mainSummary: null, wakeQueue: [] as SiblingWakeEntry[] }
        const result = await tx.signal(
          rec.taskIdOf(stored.taskId),
          UiGateResponseSignal,
          stored.signalKey,
          rec.toSignalPayload(response)
        )
        const delivered = result === 'delivered' || result === 'duplicate'
        const mainSummary = rec.decodeGateRecord(stored)
        delete doc.gates[response.id]
        const wakeQueue = delivered
          ? collectSiblingWakes({
              gates: doc.gates,
              conversationId: stored.conversationId,
              promotedKey,
              promoteScope,
              skipPreApplyTurn,
            })
          : []
        return { delivered, mainSummary, wakeQueue }
      }, ctx)

      const closedSummaries: PendingUiGateSummary[] = []
      if (outcome.mainSummary) closedSummaries.push(outcome.mainSummary)
      if (outcome.delivered && outcome.wakeQueue.length > 0) {
        await wakeSiblingGates(
          harness,
          {
            gatesDoc: PendingUiGatesDoc,
            signal: UiGateResponseSignal,
            encode: rec.toSignalPayload,
          },
          outcome.wakeQueue,
          closedSummaries,
          ctx,
          isAllowed
        )
      }

      for (const summary of closedSummaries) {
        emittedInProcess.delete(summary.gateId)
        deps.onGateClosed?.(summary)
      }
      if (outcome.delivered) harness.resume()
      return outcome.delivered
    },

    listPendingGates: (ctx) => pruneAndList(ctx),
    prunePendingGates: (ctx) => pruneAndList(ctx),
    rehydratePendingGates: (ctx) => emitActiveGates(ctx, false),
    replayPendingGates: (ctx) => emitActiveGates(ctx, true),
  }

  async function emitActiveGates(ctx: Context, force: boolean): Promise<PendingUiGateSummary[]> {
    const active = await pruneAndList(ctx)
    const allowed: PendingUiGateSummary[] = []
    for (const gate of active) {
      if (!(await isAllowed(gate.conversationId))) continue
      allowed.push(gate)
      if (force || !emittedInProcess.has(gate.gateId)) {
        emittedInProcess.set(gate.gateId, gate)
        deps.onGateOpened?.(gate)
      }
    }
    return allowed
  }
}
