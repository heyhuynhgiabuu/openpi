import type { Context } from '@earendil-works/chord/context'
import type { Harness, SessionDocToken, SignalToken } from '@earendil-works/pi-durable'
import type { ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import { grantMetaKey } from './policyDoc'
import * as rec from './uiGateRecords'
import type { PendingUiGateRecord, PendingUiGateSummary } from './uiGateRecords'

export interface SiblingWakeEntry {
  sibling: PendingUiGateRecord
  response: ExtensionUiResponse
}

export interface SiblingWakeTokens<
  TState extends { gates: Record<string, PendingUiGateRecord> },
  TSignal,
> {
  gatesDoc: SessionDocToken<TState>
  signal: SignalToken<TSignal>
  encode: (response: ExtensionUiResponse) => TSignal
}

/** Collect sibling gates that should auto-wake after a promoted grant or same-turn pre-apply skip. */
export function collectSiblingWakes(params: {
  gates: Record<string, PendingUiGateRecord>
  conversationId: number
  promotedKey: string | null
  promoteScope: 'conversation' | 'always' | null
  skipPreApplyTurn: boolean
}): SiblingWakeEntry[] {
  const queue: SiblingWakeEntry[] = []
  if (params.promotedKey && params.promoteScope) {
    const matching = rec.findMatchingSiblingGates(
      params.gates,
      params.promotedKey,
      params.conversationId,
      params.promoteScope,
      grantMetaKey
    )
    for (const sibling of matching) {
      queue.push({ sibling, response: { id: sibling.gateId, confirmed: true } })
    }
  }
  if (params.skipPreApplyTurn) {
    for (const sibling of rec.findEligiblePreApplySiblingGates(
      params.gates,
      params.conversationId
    )) {
      const autoAnswer = rec.buildPreApplyAutoApproveResponse(sibling)
      if (autoAnswer) queue.push({ sibling, response: autoAnswer })
    }
  }
  return queue
}

/**
 * Signal each sibling gate in its own commit (`pi-durable` forbids `Tx.signal` after a doc write
 * in the same transaction) and append every closed gate summary to `closedSummaries`.
 */
export async function wakeSiblingGates<
  TState extends { gates: Record<string, PendingUiGateRecord> },
  TSignal,
>(
  harness: Harness,
  tokens: SiblingWakeTokens<TState, TSignal>,
  entries: readonly SiblingWakeEntry[],
  closedSummaries: PendingUiGateSummary[],
  ctx: Context,
  isConversationAllowed?: (conversationId: number) => boolean | Promise<boolean>
): Promise<void> {
  for (const { sibling, response } of entries) {
    if (isConversationAllowed && !(await isConversationAllowed(sibling.conversationId))) continue
    const closed = await harness.commit(async (tx) => {
      const doc = await tx.doc(tokens.gatesDoc)
      if (!Object.hasOwn(doc.gates, sibling.gateId)) return null
      await tx.signal(
        rec.taskIdOf(sibling.taskId),
        tokens.signal,
        sibling.signalKey,
        tokens.encode(response)
      )
      delete doc.gates[sibling.gateId]
      return rec.decodeGateRecord(sibling)
    }, ctx)
    if (closed) closedSummaries.push(closed)
  }
}
