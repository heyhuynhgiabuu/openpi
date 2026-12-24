import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import {
  AgentDoc,
  defineDoc,
  type ConversationId,
  type ConversationRecord,
  type Tx,
} from '@earendil-works/pi-durable'
import { isDirectOrchestratorSlots } from '../../../src/lib/ipc/orchestrator'

/**
 * Durable per-conversation state and transaction helpers for opt-in `openpi.orchestrator` mode.
 * Uses `type` (not `interface`) for `OrchestratorState` because `defineDoc<T extends JsonObject>`
 * requires index-signature compatibility with `JsonObject`.
 */

export const ORCHESTRATOR_EXTENSION_NAME = 'openpi.orchestrator'
export const EXIT_PLAN_MODE_TOOL = 'exit_plan_mode'
export const ENTER_PLAN_MODE_TOOL = 'enter_plan_mode'
export const DEFAULT_REVIEW_CADENCE = 25
export const ORCHESTRATOR_REVIEW_ENTRY_KIND = 'openpi.orchestrator.review'

export const PLAN_MODE_HIDDEN_TOOLS = [
  'write',
  'edit',
  'subagent_spawn',
  'subagent_message',
  'artifact_publish',
] as const

const ORCHESTRATOR_MANAGED_TOOLS = new Set<string>([
  ...PLAN_MODE_HIDDEN_TOOLS,
  EXIT_PLAN_MODE_TOOL,
  ENTER_PLAN_MODE_TOOL,
])

export type OrchestratorPhase = 'plan' | 'execute'

export type OrchestratorPendingReview =
  | { reason: 'user_steer' }
  | { reason: 'enter_plan_mode'; detail?: string }
  | { reason: 'cadence'; turns: number }

export type OrchestratorModelSpec = {
  provider: string
  modelId: string
  thinkingLevel: ModelThinkingLevel
}

export type OrchestratorState = {
  enabled?: boolean
  phase?: OrchestratorPhase
  planner?: OrchestratorModelSpec
  executor?: OrchestratorModelSpec
  reviewCadence?: number
  executeStartedAtTurn?: number
  lastPlan?: string
  lastTransitionTaskId?: string
  pendingReview?: OrchestratorPendingReview
}

export const OrchestratorDoc = defineDoc<OrchestratorState>({
  kind: 'openpi.orchestrator.state',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({}),
  checkpointWhen: () => false,
})

export function isOrchestratorActive(
  orch: OrchestratorState | undefined
): orch is OrchestratorState & {
  enabled: true
  phase: OrchestratorPhase
  planner: OrchestratorModelSpec
  executor: OrchestratorModelSpec
} {
  return Boolean(orch?.enabled && orch.phase && orch.planner && orch.executor)
}

export function isDirectOrchestrator(orch: OrchestratorState | undefined): boolean {
  return isOrchestratorActive(orch) && isDirectOrchestratorSlots(orch.planner, orch.executor)
}

export function isSplitOrchestrator(
  orch: OrchestratorState | undefined
): orch is OrchestratorState & {
  enabled: true
  phase: OrchestratorPhase
  planner: OrchestratorModelSpec
  executor: OrchestratorModelSpec
} {
  return isOrchestratorActive(orch) && !isDirectOrchestrator(orch)
}

function appendUnique(list: string[], items: readonly string[]): string[] {
  const out = [...list]
  for (const item of items) {
    if (!out.includes(item)) out.push(item)
  }
  return out
}

/**
 * Mutate `AgentDoc.modelTools` directly inside `tx` so existing `tool_search`-loaded `add`
 * entries and user/extension `remove` entries are preserved across phase transitions.
 */
export async function updatePhaseModelTools(
  tx: Tx,
  conversationId: ConversationId,
  phase: OrchestratorPhase,
  enabled: boolean
): Promise<void> {
  const agent = await tx.doc(AgentDoc, conversationId)
  const existing = agent.modelTools

  if (Array.isArray(existing)) {
    const base = existing.filter((name) => !ORCHESTRATOR_MANAGED_TOOLS.has(name))
    if (!enabled) {
      agent.modelTools = base
      return
    }
    agent.modelTools =
      phase === 'plan'
        ? appendUnique(base, [EXIT_PLAN_MODE_TOOL])
        : appendUnique(base, [...PLAN_MODE_HIDDEN_TOOLS, ENTER_PLAN_MODE_TOOL])
    return
  }

  const baseAdd = (existing?.add ?? []).filter((name) => !ORCHESTRATOR_MANAGED_TOOLS.has(name))
  const baseRemove = (existing?.remove ?? []).filter(
    (name) => !ORCHESTRATOR_MANAGED_TOOLS.has(name)
  )

  if (!enabled) {
    if (baseAdd.length === 0 && baseRemove.length === 0) {
      delete agent.modelTools
    } else {
      const next: { add?: string[]; remove?: string[] } = {}
      if (baseAdd.length > 0) next.add = baseAdd
      if (baseRemove.length > 0) next.remove = baseRemove
      agent.modelTools = next
    }
    return
  }

  if (phase === 'plan') {
    const nextAdd = appendUnique(baseAdd, [EXIT_PLAN_MODE_TOOL])
    const nextRemove = appendUnique(baseRemove, [...PLAN_MODE_HIDDEN_TOOLS, ENTER_PLAN_MODE_TOOL])
    agent.modelTools = { add: nextAdd, remove: nextRemove }
    return
  }

  const nextAdd = appendUnique(baseAdd, [ENTER_PLAN_MODE_TOOL])
  const nextRemove = appendUnique(baseRemove, [EXIT_PLAN_MODE_TOOL])
  agent.modelTools = { add: nextAdd, remove: nextRemove }
}

export function needsPhaseToolsSync(
  modelTools: string[] | { add?: string[]; remove?: string[] } | undefined,
  phase: OrchestratorPhase,
  split = true
): boolean {
  if (!split) {
    if (Array.isArray(modelTools)) {
      return modelTools.includes(EXIT_PLAN_MODE_TOOL) || modelTools.includes(ENTER_PLAN_MODE_TOOL)
    }
    const add = modelTools?.add ?? []
    const remove = modelTools?.remove ?? []
    return (
      add.some((name) => ORCHESTRATOR_MANAGED_TOOLS.has(name)) ||
      remove.some((name) => ORCHESTRATOR_MANAGED_TOOLS.has(name))
    )
  }
  const expectedAdded = phase === 'plan' ? EXIT_PLAN_MODE_TOOL : ENTER_PLAN_MODE_TOOL
  const expectedRemoved = phase === 'plan' ? ENTER_PLAN_MODE_TOOL : EXIT_PLAN_MODE_TOOL
  if (Array.isArray(modelTools)) {
    return !modelTools.includes(expectedAdded) || modelTools.includes(expectedRemoved)
  }
  const add = modelTools?.add ?? []
  const remove = modelTools?.remove ?? []
  const hiddenMismatch =
    phase === 'plan'
      ? PLAN_MODE_HIDDEN_TOOLS.some((name) => !remove.includes(name))
      : PLAN_MODE_HIDDEN_TOOLS.some((name) => remove.includes(name))
  return !add.includes(expectedAdded) || !remove.includes(expectedRemoved) || hiddenMismatch
}

/** Apply target phase model, thinking level, and `modelTools` atomically inside `tx`. */
export async function applyOrchestratorPhaseInTx(
  tx: Tx,
  conversationId: ConversationId,
  orch: OrchestratorState,
  nextPhase: OrchestratorPhase,
  extra?: {
    executeStartedAtTurn?: number
    lastPlan?: string
    transitionTaskId?: string
    deferModelTools?: boolean
    pendingReview?: OrchestratorPendingReview
  }
): Promise<void> {
  const direct = Boolean(
    orch.enabled &&
    orch.planner &&
    orch.executor &&
    isDirectOrchestratorSlots(orch.planner, orch.executor)
  )
  const effectivePhase: OrchestratorPhase = direct ? 'plan' : nextPhase
  const target = effectivePhase === 'plan' ? orch.planner : orch.executor
  orch.phase = effectivePhase
  if (extra?.transitionTaskId !== undefined) {
    orch.lastTransitionTaskId = extra.transitionTaskId
  }
  if (direct) {
    delete orch.executeStartedAtTurn
    delete orch.pendingReview
  } else if (effectivePhase === 'execute') {
    delete orch.pendingReview
    if (extra?.executeStartedAtTurn !== undefined) {
      orch.executeStartedAtTurn = extra.executeStartedAtTurn
    }
    if (extra?.lastPlan !== undefined) {
      orch.lastPlan = extra.lastPlan
    }
  } else {
    delete orch.executeStartedAtTurn
    if (extra?.pendingReview !== undefined) {
      orch.pendingReview = extra.pendingReview
    } else {
      delete orch.pendingReview
    }
  }

  if (target) {
    const agent = await tx.doc(AgentDoc, conversationId)
    const sameModel =
      agent.model?.provider === target.provider && agent.model?.modelId === target.modelId
    if (!sameModel) {
      agent.model = { provider: target.provider, modelId: target.modelId }
    }
    if (agent.thinkingLevel !== target.thinkingLevel) {
      agent.thinkingLevel = target.thinkingLevel
    }
  }

  if (extra?.deferModelTools !== true) {
    await updatePhaseModelTools(tx, conversationId, effectivePhase, !direct)
  }
}

/** Reset an active orchestrator conversation from `execute` (or pending review) back to `plan` inside `tx`. */
export async function resetOrchestratorToPlanInTx(
  tx: Tx,
  conversationId: ConversationId
): Promise<boolean> {
  const orch = await tx.doc(OrchestratorDoc, conversationId)
  if (!isOrchestratorActive(orch)) return false
  if (orch.phase !== 'execute' && orch.pendingReview === undefined) return false
  await applyOrchestratorPhaseInTx(tx, conversationId, orch, 'plan')
  return true
}

/**
 * Reset forked user conversations back to `plan` phase with the Planner model.
 * `OrchestratorDoc` uses `fork: 'current'`, so forked task-owned subagents inherit a snapshot row;
 * guarding on `conversation.owner !== undefined` skips `applyOrchestratorPhaseInTx` so their
 * worker tools are never reset to `plan`.
 */
export async function onForkOrchestratorReset(
  tx: Tx,
  conversation: ConversationRecord
): Promise<void> {
  if (conversation.parent === undefined || conversation.owner !== undefined) return
  const orch = await tx.doc(OrchestratorDoc, conversation.id)
  if (!orch.enabled) return
  await applyOrchestratorPhaseInTx(tx, conversation.id, orch, 'plan')
}
