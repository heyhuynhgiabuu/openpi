import { z } from 'zod'

/**
 * Shared Zod schemas & types for opt-in `openpi.orchestrator` mode across IPC,
 * preload, durable main host, and SolidJS renderer.
 */

export const orchestratorPhaseSchema = z.enum(['plan', 'execute'])
export type OrchestratorPhase = z.infer<typeof orchestratorPhaseSchema>

export const orchestratorThinkingLevelSchema = z.enum([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])

export const orchestratorModelInputSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
  thinkingLevel: orchestratorThinkingLevelSchema.optional(),
})
export type OrchestratorModelInput = z.infer<typeof orchestratorModelInputSchema>

export const orchestratorModelSlotSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
  thinkingLevel: z.string().min(1),
  name: z.string().optional(),
})
export type OrchestratorModelSlot = z.infer<typeof orchestratorModelSlotSchema>

export const openPiOrchestratorViewSchema = z.object({
  enabled: z.boolean(),
  phase: orchestratorPhaseSchema,
  planner: orchestratorModelSlotSchema,
  executor: orchestratorModelSlotSchema,
  reviewCadence: z.number().int().min(1).max(200),
  executeStartedAtTurn: z.number().int().nonnegative().optional(),
  direct: z.boolean().optional(),
})
export type OpenPiOrchestratorView = z.infer<typeof openPiOrchestratorViewSchema>

export function isDirectOrchestratorSlots(
  planner: Pick<OrchestratorModelSlot, 'provider' | 'modelId' | 'thinkingLevel'>,
  executor: Pick<OrchestratorModelSlot, 'provider' | 'modelId' | 'thinkingLevel'>
): boolean {
  return (
    planner.provider === executor.provider &&
    planner.modelId === executor.modelId &&
    planner.thinkingLevel === executor.thinkingLevel
  )
}

export const setOrchestratorSchema = z.object({
  enabled: z.boolean(),
  planner: orchestratorModelInputSchema.optional(),
  executor: orchestratorModelInputSchema.optional(),
  reviewCadence: z.number().int().min(1).max(200).optional(),
})
export type SetOrchestrator = z.infer<typeof setOrchestratorSchema>
