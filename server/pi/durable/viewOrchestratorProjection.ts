import type { Models } from '@earendil-works/pi-ai'
import type { JsonObject } from '@earendil-works/pi-durable'
import { z } from 'zod'
import type { OpenPiConversationModel, OpenPiOrchestratorView } from '../../../src/lib/ipc'
import {
  DEFAULT_REVIEW_CADENCE,
  isDirectOrchestrator,
  isOrchestratorActive,
  type OrchestratorModelSpec,
  type OrchestratorState,
} from './orchestratorDoc'

/**
 * Pure projection helpers deriving live `model` / `thinkingLevel` from `pi.agent`
 * and `OpenPiOrchestratorView` from `OrchestratorDoc`. Zero `electron` imports.
 */

const agentDocSchema = z
  .object({
    model: z
      .object({
        provider: z.string().min(1),
        modelId: z.string().min(1),
      })
      .optional(),
    thinkingLevel: z.string().min(1).optional(),
  })
  .passthrough()

export function projectLiveAgentModel(
  docs: Readonly<Record<string, JsonObject>>,
  fallback: { model: OpenPiConversationModel | null; thinkingLevel: string | null },
  models?: Models
): { model: OpenPiConversationModel | null; thinkingLevel: string | null } {
  const parsed = agentDocSchema.safeParse(docs['pi.agent'])
  if (!parsed.success) return fallback

  let model = fallback.model
  let thinkingLevel = parsed.data.thinkingLevel ?? fallback.thinkingLevel
  const ref = parsed.data.model
  if (ref) {
    const resolved = models?.getModel(ref.provider, ref.modelId)
    if (resolved) {
      model = {
        provider: resolved.provider,
        modelId: resolved.id,
        name: resolved.name,
        reasoning: resolved.reasoning,
        contextWindow: resolved.contextWindow,
      }
    } else if (models !== undefined) {
      // Saved `pi.agent` model is missing from the loaded registry: yield to attached fallback
      // (`fallback.model` / `fallback.thinkingLevel`) instead of synthesizing a ghost model.
      model = fallback.model
      thinkingLevel = fallback.thinkingLevel
    } else if (
      fallback.model &&
      fallback.model.provider === ref.provider &&
      fallback.model.modelId === ref.modelId
    ) {
      model = fallback.model
    } else {
      model = { provider: ref.provider, modelId: ref.modelId }
    }
  }

  return { model, thinkingLevel }
}

function projectSlot(
  spec: OrchestratorModelSpec,
  models?: Models
): OpenPiOrchestratorView['planner'] {
  const resolved = models?.getModel(spec.provider, spec.modelId)
  return resolved
    ? {
        provider: spec.provider,
        modelId: spec.modelId,
        thinkingLevel: spec.thinkingLevel,
        name: resolved.name,
      }
    : {
        provider: spec.provider,
        modelId: spec.modelId,
        thinkingLevel: spec.thinkingLevel,
      }
}

export function projectOrchestratorView(
  orch: OrchestratorState | undefined,
  models?: Models
): OpenPiOrchestratorView | undefined {
  if (!isOrchestratorActive(orch)) return undefined
  const view: OpenPiOrchestratorView = {
    enabled: true,
    phase: orch.phase,
    planner: projectSlot(orch.planner, models),
    executor: projectSlot(orch.executor, models),
    reviewCadence: orch.reviewCadence ?? DEFAULT_REVIEW_CADENCE,
  }
  if (orch.executeStartedAtTurn !== undefined) {
    view.executeStartedAtTurn = orch.executeStartedAtTurn
  }
  if (isDirectOrchestrator(orch)) {
    view.direct = true
  }
  return view
}
