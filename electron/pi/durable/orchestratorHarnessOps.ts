import type { Context } from '@earendil-works/chord/context'
import { clampThinkingLevel, type Models, type ModelThinkingLevel } from '@earendil-works/pi-ai'
import { AgentDoc, LiveDoc, type Harness } from '@earendil-works/pi-durable'
import { conversationIdOf } from './ids'
import {
  applyOrchestratorPhaseInTx,
  DEFAULT_REVIEW_CADENCE,
  isOrchestratorActive,
  needsPhaseToolsSync,
  OrchestratorDoc,
  resetOrchestratorToPlanInTx,
  updatePhaseModelTools,
  type OrchestratorModelSpec,
  type OrchestratorState,
} from './orchestratorDoc'
import { ConversationPolicyDoc } from './policyDoc'
import type { DurableModelRef } from './types'

/**
 * Harness-level helpers for `openpi.orchestrator`:
 * - Idle-submit safety net (resets `execute → plan` after abort / `model_error` / `turn_limit`).
 * - Atomic enable/disable/reconfigure of `OrchestratorDoc` + `AgentDoc`.
 * - Atomic disable when user selects a plain model via `set_model`.
 */

export interface SetOrchestratorHarnessInput {
  enabled: boolean
  planner?: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel }
  executor?: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel }
  reviewCadence?: number
}

export interface AppliedOrchestratorResult {
  enabled: boolean
  model?: DurableModelRef
  thinkingLevel?: ModelThinkingLevel
}

function clampSpec(
  models: Models,
  spec: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel },
  fallbackThinking: ModelThinkingLevel
): OrchestratorModelSpec {
  const resolved = models.getModel(spec.provider, spec.modelId)
  if (!resolved) {
    throw new Error(`Model ${spec.provider}/${spec.modelId} not found`)
  }
  const thinkingLevel = clampThinkingLevel(resolved, spec.thinkingLevel ?? fallbackThinking)
  return { provider: spec.provider, modelId: spec.modelId, thinkingLevel }
}

/**
 * Safety net for runs that terminated via abort, `model_error`, `turn_limit`, or `restart_limit`
 * (where pi-durable's `GenerationTask.afterRun` does not fire). Resets `execute → plan`
 * atomically when the conversation is idle before admitting new user input.
 */
export async function resetOrchestratorIfIdleBeforeSubmit(
  harness: Harness,
  conversationId: number,
  ctx: Context
): Promise<void> {
  const convId = conversationIdOf(conversationId)
  const [snap, agentSnap] = await Promise.all([
    harness.snapshot(OrchestratorDoc, convId, ctx),
    harness.snapshot(AgentDoc, convId, ctx),
  ])
  if (!isOrchestratorActive(snap)) return
  const needsReset = snap.phase === 'execute'
  const needsSync = snap.phase === 'plan' && needsPhaseToolsSync(agentSnap?.modelTools, 'plan')
  if (!needsReset && !needsSync) return
  await harness.commit(async (tx) => {
    const live = await tx.doc(LiveDoc, convId)
    if (live.run) return
    if (!(await resetOrchestratorToPlanInTx(tx, convId))) {
      const orch = await tx.doc(OrchestratorDoc, convId)
      if (isOrchestratorActive(orch) && orch.phase === 'plan') {
        await updatePhaseModelTools(tx, convId, 'plan', true)
      }
    }
  }, ctx)
}

/** Enable, update, or disable Orchestrator mode on a single durable conversation. */
export async function setConversationOrchestrator(
  harness: Harness,
  models: Models,
  conversationId: number,
  input: SetOrchestratorHarnessInput,
  ctx: Context
): Promise<AppliedOrchestratorResult> {
  const convId = conversationIdOf(conversationId)
  const policySnap = await harness.snapshot(ConversationPolicyDoc, convId, ctx)
  if (policySnap?.rootConversationId !== undefined) {
    throw new Error('Orchestrator mode is not supported in subagent conversations')
  }
  if (!input.enabled) {
    await harness.commit(async (tx) => {
      const orch = await tx.doc(OrchestratorDoc, convId)
      if (!orch.enabled) return
      orch.enabled = false
      delete orch.phase
      delete orch.executeStartedAtTurn
      await updatePhaseModelTools(tx, convId, 'plan', false)
    }, ctx)
    return { enabled: false }
  }

  if (!input.planner || !input.executor) {
    throw new Error('Enabling Orchestrator requires both planner and executor models')
  }
  const planner = clampSpec(models, input.planner, 'high')
  const executor = clampSpec(models, input.executor, 'low')
  const reviewCadence =
    input.reviewCadence !== undefined
      ? Math.max(1, Math.min(200, Math.floor(input.reviewCadence)))
      : DEFAULT_REVIEW_CADENCE

  await harness.commit(async (tx) => {
    const orch = await tx.doc(OrchestratorDoc, convId)
    orch.enabled = true
    orch.planner = planner
    orch.executor = executor
    orch.reviewCadence = reviewCadence
    await applyOrchestratorPhaseInTx(tx, convId, orch, 'plan')
  }, ctx)

  return {
    enabled: true,
    model: { provider: planner.provider, modelId: planner.modelId },
    thinkingLevel: planner.thinkingLevel,
  }
}

/**
 * Atomically disable Orchestrator (if active) and apply a plain model/thinking change.
 * Called by `set_model` so picking any plain model leaves no stale orchestrator state or tools.
 */
export async function disableOrchestratorAndConfigure(
  harness: Harness,
  conversationId: number,
  change: { model?: DurableModelRef; thinkingLevel?: ModelThinkingLevel },
  ctx: Context
): Promise<void> {
  const convId = conversationIdOf(conversationId)
  const snap = await harness.snapshot(OrchestratorDoc, convId, ctx)
  const needsDisable = snap?.enabled === true
  await harness.commit(async (tx) => {
    if (needsDisable) {
      const orch = await tx.doc(OrchestratorDoc, convId)
      if (orch.enabled) {
        orch.enabled = false
        delete orch.phase
        delete orch.executeStartedAtTurn
        await updatePhaseModelTools(tx, convId, 'plan', false)
      }
    }
    const agent = await tx.doc(AgentDoc, convId)
    if (change.model) agent.model = { ...change.model }
    if (change.thinkingLevel !== undefined) agent.thinkingLevel = change.thinkingLevel
  }, ctx)
}

/**
 * Update `AgentDoc.thinkingLevel` and, when Orchestrator is active, mirror the change onto
 * the currently active phase's stored `OrchestratorModelSpec` so it persists across turns.
 */
export async function setThinkingWithOrchestrator(
  harness: Harness,
  conversationId: number,
  level: ModelThinkingLevel,
  ctx: Context
): Promise<void> {
  const convId = conversationIdOf(conversationId)
  const snap = await harness.snapshot(OrchestratorDoc, convId, ctx)
  const isOrch = snap?.enabled === true
  await harness.commit(async (tx) => {
    const agent = await tx.doc(AgentDoc, convId)
    agent.thinkingLevel = level
    if (!isOrch) return
    const orch: OrchestratorState = await tx.doc(OrchestratorDoc, convId)
    if (!orch.enabled) return
    if (orch.phase === 'execute' && orch.executor) {
      orch.executor = { ...orch.executor, thinkingLevel: level }
    } else if (orch.planner) {
      orch.planner = { ...orch.planner, thinkingLevel: level }
    }
  }, ctx)
}

export function createOrchestratorHarnessActions(
  harness: Harness,
  models: Models,
  ctx: Context,
  onChanged?: (conversationId: number) => void
) {
  return {
    async setOrchestrator(conversationId: number, input: SetOrchestratorHarnessInput) {
      const result = await setConversationOrchestrator(harness, models, conversationId, input, ctx)
      onChanged?.(conversationId)
      return result
    },
    async disableOrchestratorAndConfigure(
      conversationId: number,
      change: { model?: DurableModelRef; thinkingLevel?: ModelThinkingLevel }
    ) {
      await disableOrchestratorAndConfigure(harness, conversationId, change, ctx)
      onChanged?.(conversationId)
    },
    async setThinkingWithOrchestrator(conversationId: number, level: ModelThinkingLevel) {
      await setThinkingWithOrchestrator(harness, conversationId, level, ctx)
      onChanged?.(conversationId)
    },
  }
}
