import { clampThinkingLevel, type ModelThinkingLevel, type Models } from '@earendil-works/pi-ai'
import type { ModelRef } from '@earendil-works/pi-durable'
import type { SubagentModelSetting, SubagentsSettings } from '../../services/settingsSchemas'

/**
 * Pure model/thinking parsing and resolution for OpenPi durable subagents.
 *
 * Precedence: Settings preset override (case-insensitive; `'inherit'` stops immediately) ->
 * Preset frontmatter (`models:` / `model:`) -> Settings default subagent model -> Parent model.
 */

export const VALID_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

export interface SubagentModelSpec {
  model: string
  thinking?: string
}

export type SubagentModelSource = 'override' | 'frontmatter' | 'default' | 'inherit'

export interface ResolvedSubagentModelCandidate {
  ref: ModelRef
  label: string
  thinkingLevel: ModelThinkingLevel
  source: SubagentModelSource
}

export type SubagentModelPlan =
  | {
      ok: true
      candidates: readonly ResolvedSubagentModelCandidate[]
      source: SubagentModelSource
      skipped: readonly { model: string; reason: string }[]
    }
  | { ok: false; error: string; source: SubagentModelSource }

export function parseThinkingLevel(raw: string | undefined): ModelThinkingLevel | undefined {
  if (!raw) return undefined
  const normalized = raw.trim().toLowerCase()
  return VALID_THINKING_LEVELS.find((lvl) => lvl === normalized)
}

/** Split `<provider>/<modelId>` on the FIRST `/` so model IDs like `deepseek-ai/v4` work. */
export function parseProviderModelRef(raw: string): ModelRef | null {
  const trimmed = raw.trim()
  const idx = trimmed.indexOf('/')
  if (idx <= 0 || idx === trimmed.length - 1) return null
  const provider = trimmed.slice(0, idx).trim()
  const modelId = trimmed.slice(idx + 1).trim()
  return provider && modelId ? { provider, modelId } : null
}

function splitListField(raw: string | readonly string[] | undefined): string[] {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw
      .map((item) =>
        String(item)
          .trim()
          .replace(/^["']|["']$/g, '')
      )
      .filter(Boolean)
  }
  const str = String(raw).trim()
  const unwrapped = str.startsWith('[') && str.endsWith(']') ? str.slice(1, -1) : str
  return unwrapped
    .split(',')
    .map((item) => item.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
}

export function parseSubagentModelSpecs(
  modelsRaw: string | readonly string[] | undefined,
  modelRaw?: string,
  thinkingRaw?: string | readonly string[] | undefined
): SubagentModelSpec[] {
  const entries = splitListField(modelsRaw ?? modelRaw)
  if (entries.length === 0) return []
  const thinkings = splitListField(thinkingRaw)
  const specs: SubagentModelSpec[] = []
  const seen = new Set<string>()
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (!entry) continue
    const parts = entry.split(/\s+/)
    const model = parts[0] ?? ''
    if (!model) continue
    const dedupKey = model.toLowerCase() === 'inherit' ? 'inherit' : model
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    const thinking =
      (parts.length >= 2 ? parts[1] : undefined) ??
      thinkings[i] ??
      (thinkings.length === 1 ? thinkings[0] : undefined)
    specs.push(thinking ? { model, thinking } : { model })
  }
  return specs
}

function findPresetOverride(
  presetModels: Readonly<Record<string, SubagentModelSetting>> | undefined,
  presetName: string | undefined
): SubagentModelSetting | undefined {
  if (!presetModels || !presetName) return undefined
  const key = presetName.trim().toLowerCase()
  for (const [candidateKey, value] of Object.entries(presetModels)) {
    if (candidateKey.trim().toLowerCase() === key) return value
  }
  return undefined
}

async function resolveExplicitChain(input: {
  specs: readonly SubagentModelSpec[]
  source: Exclude<SubagentModelSource, 'inherit'>
  models: Models | undefined
  requestedThinking: ModelThinkingLevel | undefined
  parentThinking: ModelThinkingLevel
}): Promise<SubagentModelPlan> {
  const candidates: ResolvedSubagentModelCandidate[] = []
  const skipped: { model: string; reason: string }[] = []
  const seen = new Set<string>()

  for (const spec of input.specs) {
    const ref = parseProviderModelRef(spec.model)
    if (!ref) {
      skipped.push({ model: spec.model, reason: 'invalid provider/modelId format' })
      continue
    }
    const label = `${ref.provider}/${ref.modelId}`
    if (seen.has(label)) continue
    seen.add(label)
    const desiredThinking = parseThinkingLevel(spec.thinking) ?? input.requestedThinking

    if (!input.models) {
      candidates.push({
        ref,
        label,
        thinkingLevel: desiredThinking ?? input.parentThinking,
        source: input.source,
      })
      continue
    }
    const modelObj = input.models.getModel(ref.provider, ref.modelId)
    if (!modelObj) {
      skipped.push({ model: label, reason: 'not found in model registry' })
      continue
    }
    let hasAuth = false
    try {
      hasAuth = Boolean(await input.models.checkAuth(ref.provider))
    } catch {
      hasAuth = false
    }
    if (!hasAuth) {
      skipped.push({ model: label, reason: `provider "${ref.provider}" is not authenticated` })
      continue
    }
    candidates.push({
      ref,
      label,
      thinkingLevel: clampThinkingLevel(modelObj, desiredThinking ?? input.parentThinking),
      source: input.source,
    })
  }

  if (candidates.length === 0) {
    const detail = skipped.map((s) => `${s.model} (${s.reason})`).join('; ')
    return {
      ok: false,
      source: input.source,
      error: `No configured subagent model is available (${input.source}): ${detail || 'empty model list'}`,
    }
  }
  return { ok: true, candidates, source: input.source, skipped }
}

function inheritParentPlan(input: {
  parentModel: ModelRef | undefined
  parentThinking: ModelThinkingLevel
  presetThinking: ModelThinkingLevel | undefined
  requestedThinking: ModelThinkingLevel | undefined
  models: Models | undefined
}): SubagentModelPlan {
  if (!input.parentModel) return { ok: true, candidates: [], source: 'inherit', skipped: [] }
  const target = input.presetThinking ?? input.requestedThinking ?? input.parentThinking
  const resolved = input.models?.getModel(input.parentModel.provider, input.parentModel.modelId)
  return {
    ok: true,
    source: 'inherit',
    skipped: [],
    candidates: [
      {
        ref: input.parentModel,
        label: `${input.parentModel.provider}/${input.parentModel.modelId}`,
        thinkingLevel: resolved ? clampThinkingLevel(resolved, target) : target,
        source: 'inherit',
      },
    ],
  }
}

export async function resolveSubagentModelPlan(input: {
  preset?: { name: string; modelSpecs?: readonly SubagentModelSpec[]; thinking?: string }
  settings?: SubagentsSettings
  parentModel: ModelRef | undefined
  parentThinking: ModelThinkingLevel
  requestedThinking?: ModelThinkingLevel
  models?: Models
}): Promise<SubagentModelPlan> {
  const presetThinking = parseThinkingLevel(input.preset?.thinking)

  const presetOverride = findPresetOverride(input.settings?.presetModels, input.preset?.name)
  if (presetOverride === 'inherit') {
    return inheritParentPlan({
      parentModel: input.parentModel,
      parentThinking: input.parentThinking,
      presetThinking: undefined,
      requestedThinking: input.requestedThinking,
      models: input.models,
    })
  }
  if (presetOverride !== undefined) {
    return resolveExplicitChain({
      specs: [
        {
          model: `${presetOverride.provider}/${presetOverride.modelId}`,
          thinking: presetOverride.thinkingLevel,
        },
      ],
      source: 'override',
      models: input.models,
      requestedThinking: input.requestedThinking,
      parentThinking: input.parentThinking,
    })
  }

  const frontmatterSpecs = input.preset?.modelSpecs
  if (frontmatterSpecs && frontmatterSpecs.length > 0) {
    const first = frontmatterSpecs[0]
    if (first && first.model.toLowerCase() === 'inherit') {
      return inheritParentPlan({
        parentModel: input.parentModel,
        parentThinking: input.parentThinking,
        presetThinking: parseThinkingLevel(first.thinking) ?? presetThinking,
        requestedThinking: input.requestedThinking,
        models: input.models,
      })
    }
    return resolveExplicitChain({
      specs: frontmatterSpecs.map((s) =>
        s.thinking || !presetThinking ? s : { ...s, thinking: presetThinking }
      ),
      source: 'frontmatter',
      models: input.models,
      requestedThinking: input.requestedThinking,
      parentThinking: input.parentThinking,
    })
  }

  const defaultModel = input.settings?.defaultModel
  if (defaultModel && defaultModel !== 'inherit') {
    return resolveExplicitChain({
      specs: [
        {
          model: `${defaultModel.provider}/${defaultModel.modelId}`,
          thinking: defaultModel.thinkingLevel ?? presetThinking,
        },
      ],
      source: 'default',
      models: input.models,
      requestedThinking: input.requestedThinking,
      parentThinking: input.parentThinking,
    })
  }

  return inheritParentPlan({
    parentModel: input.parentModel,
    parentThinking: input.parentThinking,
    presetThinking,
    requestedThinking: input.requestedThinking,
    models: input.models,
  })
}
