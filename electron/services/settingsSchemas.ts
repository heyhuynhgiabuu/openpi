import { z } from 'zod'

/**
 * Zod schemas and shared types for OpenPi `settings.json` (`~/.pi/agent/settings.json` and
 * trusted `<cwd>/.pi/settings.json`). Kept separate from `settingsStore.ts` to keep both files
 * compact and reusable across IPC and durable runtime modules.
 */

export const defaultProjectTrustSchema = z.enum(['never', 'ask', 'always'])
export type DefaultProjectTrust = z.infer<typeof defaultProjectTrustSchema>

export const thinkingLevelSettingSchema = z.enum([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])
export type ThinkingLevelSetting = z.infer<typeof thinkingLevelSettingSchema>

export const explicitModelRefSettingSchema = z.object({
  provider: z.string().min(1),
  modelId: z.string().min(1),
  thinkingLevel: thinkingLevelSettingSchema.optional(),
})
export type ExplicitModelRefSetting = z.infer<typeof explicitModelRefSettingSchema>

export const subagentModelSpecSchema = z.union([
  z.literal('inherit'),
  explicitModelRefSettingSchema,
])
export type SubagentModelSetting = z.infer<typeof subagentModelSpecSchema>

export const subagentsSettingsSchema = z.object({
  defaultModel: subagentModelSpecSchema.optional(),
  presetModels: z.record(z.string(), subagentModelSpecSchema).optional(),
})
export type SubagentsSettings = z.infer<typeof subagentsSettingsSchema>

export const orchestratorSettingsSchema = z.object({
  planner: explicitModelRefSettingSchema.optional(),
  executor: explicitModelRefSettingSchema.optional(),
  reviewCadence: z.number().int().min(1).max(200).optional(),
})
export type OrchestratorSettings = z.infer<typeof orchestratorSettingsSchema>

export const rawRecordSchema = z.record(z.string(), z.unknown())
export const stringArraySchema = z.array(z.string())

export interface OpenPiSettings {
  defaultProvider?: string
  defaultModel?: string
  defaultThinkingLevel?: string
  modelThinkingLevels?: Record<string, string>
  defaultProjectTrust?: DefaultProjectTrust
  extensions?: string[]
  subagents?: SubagentsSettings
  orchestrator?: OrchestratorSettings
}

export type RawSettingsRecord = Record<string, unknown>

/**
 * Normalize a raw `subagents` settings object, retaining only valid `defaultModel` and valid
 * `presetModels` entries so one malformed entry never discards valid sibling overrides.
 */
export function normalizeSubagentsSettings(raw: unknown): SubagentsSettings | undefined {
  const rec = rawRecordSchema.safeParse(raw)
  if (!rec.success) return undefined
  const out: SubagentsSettings = {}
  if ('defaultModel' in rec.data) {
    const parsed = subagentModelSpecSchema.safeParse(rec.data.defaultModel)
    if (parsed.success) out.defaultModel = parsed.data
  }
  if ('presetModels' in rec.data) {
    const presetRec = rawRecordSchema.safeParse(rec.data.presetModels)
    if (presetRec.success) {
      const normalized: Record<string, SubagentModelSetting> = {}
      for (const [key, val] of Object.entries(presetRec.data)) {
        const trimmed = key.trim().toLowerCase()
        if (
          !trimmed ||
          trimmed === '__proto__' ||
          trimmed === 'constructor' ||
          trimmed === 'prototype'
        ) {
          continue
        }
        const parsed = subagentModelSpecSchema.safeParse(val)
        if (parsed.success) normalized[trimmed] = parsed.data
      }
      if (Object.keys(normalized).length > 0) out.presetModels = normalized
    }
  }
  return out.defaultModel !== undefined || out.presetModels !== undefined ? out : undefined
}

/**
 * Normalize a raw `orchestrator` settings object, retaining each valid field independently
 * so one malformed entry never discards sibling overrides.
 */
export function normalizeOrchestratorSettings(raw: unknown): OrchestratorSettings | undefined {
  const rec = rawRecordSchema.safeParse(raw)
  if (!rec.success) return undefined
  const out: OrchestratorSettings = {}
  if ('planner' in rec.data) {
    const parsed = explicitModelRefSettingSchema.safeParse(rec.data.planner)
    if (parsed.success) out.planner = parsed.data
  }
  if ('executor' in rec.data) {
    const parsed = explicitModelRefSettingSchema.safeParse(rec.data.executor)
    if (parsed.success) out.executor = parsed.data
  }
  if ('reviewCadence' in rec.data) {
    const parsed = z.number().int().min(1).max(200).safeParse(rec.data.reviewCadence)
    if (parsed.success) out.reviewCadence = parsed.data
  }
  return out.planner !== undefined || out.executor !== undefined || out.reviewCadence !== undefined
    ? out
    : undefined
}
