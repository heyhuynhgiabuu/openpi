import { Check, ChevronRight, RotateCcw } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { ModelInfo, PiSettings, SubagentPresetInfo } from '../../lib/ipc'
import { ModelThinkingPicker, type ModelThinkingValue } from '../ui/ModelThinkingPicker'

export interface SubagentModelsSectionProps {
  scope: 'global' | 'project'
  local: PiSettings
  globalSettings: PiSettings
  models: readonly ModelInfo[]
  presets: readonly SubagentPresetInfo[]
  savedKey: string | null
  highlighted?: boolean
  onSetDefaultModel: (value: unknown) => void
  onClearDefaultModel: () => void
  onSetPresetModel: (presetKey: string, value: unknown) => void
  onClearPresetModel: (presetKey: string) => void
}

type RawSubagentModel =
  | 'inherit'
  | { provider: string; modelId: string; thinkingLevel?: string }
  | undefined

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function parseSettingModel(raw: unknown): RawSubagentModel {
  if (raw === 'inherit') return 'inherit'
  const rec = asRecord(raw)
  if (!rec) return undefined
  if (typeof rec.provider !== 'string' || typeof rec.modelId !== 'string') return undefined
  if (!rec.provider || !rec.modelId) return undefined
  return typeof rec.thinkingLevel === 'string' && rec.thinkingLevel
    ? { provider: rec.provider, modelId: rec.modelId, thinkingLevel: rec.thinkingLevel }
    : { provider: rec.provider, modelId: rec.modelId }
}

function parseFrontmatterModel(preset: SubagentPresetInfo): RawSubagentModel {
  const first = preset.frontmatterModels[0]
  if (!first) return undefined
  if (first.model.toLowerCase() === 'inherit') return 'inherit'
  const idx = first.model.indexOf('/')
  if (idx <= 0 || idx === first.model.length - 1) return undefined
  const provider = first.model.slice(0, idx)
  const modelId = first.model.slice(idx + 1)
  const thinkingLevel = first.thinking ?? preset.thinking ?? undefined
  return thinkingLevel ? { provider, modelId, thinkingLevel } : { provider, modelId }
}

function findCaseInsensitive(
  map: Record<string, unknown> | undefined,
  name: string
): { key: string; value: RawSubagentModel } | undefined {
  if (!map) return undefined
  const target = name.trim().toLowerCase()
  for (const [k, v] of Object.entries(map)) {
    if (k.trim().toLowerCase() === target) {
      const parsed = parseSettingModel(v)
      if (parsed !== undefined) return { key: k, value: parsed }
    }
  }
  return undefined
}

export function SubagentModelsSection(props: SubagentModelsSectionProps) {
  const [showHidden, setShowHidden] = createSignal(false)
  const hiddenChevronClass = createMemo(() => (showHidden() ? 'is-rotated' : ''))

  const localSub = () => asRecord(props.local.subagents)
  const fallbackSub = () =>
    props.scope === 'project' ? asRecord(props.globalSettings.subagents) : undefined

  const defaultExplicit = () => parseSettingModel(localSub()?.defaultModel)
  const defaultEffective = () =>
    defaultExplicit() ?? parseSettingModel(fallbackSub()?.defaultModel) ?? 'inherit'

  const visiblePresets = createMemo(() => props.presets.filter((p) => !p.hidden))
  const hiddenPresets = createMemo(() => props.presets.filter((p) => p.hidden))

  const renderPresetRow = (preset: SubagentPresetInfo, isLast: () => boolean) => {
    const localPresetMap = () => asRecord(localSub()?.presetModels)
    const fallbackPresetMap = () => asRecord(fallbackSub()?.presetModels)
    const explicitHit = () => findCaseInsensitive(localPresetMap(), preset.name)
    const fallbackHit = () => findCaseInsensitive(fallbackPresetMap(), preset.name)
    const frontmatterVal = () => parseFrontmatterModel(preset)

    const resolved = createMemo<{
      value: ModelThinkingValue
      source: 'Override' | 'Frontmatter' | 'Default' | 'Inherit'
    }>(() => {
      const hit = explicitHit() ?? fallbackHit()
      if (hit?.value !== undefined) {
        return { value: hit.value, source: 'Override' }
      }
      const fm = frontmatterVal()
      if (fm !== undefined) {
        return { value: fm, source: fm === 'inherit' ? 'Inherit' : 'Frontmatter' }
      }
      const def = defaultEffective()
      if (def !== 'inherit') {
        return { value: def, source: 'Default' }
      }
      return { value: 'inherit', source: 'Inherit' }
    })

    const presetKey = () => explicitHit()?.key ?? preset.name
    const isExplicit = () => explicitHit() !== undefined
    const justSaved = () => props.savedKey === `preset:${presetKey()}`
    const frontmatterChainCount = () => preset.frontmatterModels.length

    return (
      <div
        class={`osp-row${isLast() ? ' osp-row-last' : ''}${props.scope === 'project' && isExplicit() ? ' osp-row-override' : ''}`}
      >
        <div class="osp-row-left">
          <div class="osp-row-name">
            <span>{preset.name}</span>
            <span class="osp-pill-muted">{preset.scope}</span>
            <Show when={preset.readonly}>
              <span class="osp-pill-muted">read-only</span>
            </Show>
            <span
              class={`osp-pill-source${resolved().source === 'Override' ? ' is-override' : ''}`}
            >
              {resolved().source}
            </span>
            <Show when={justSaved()}>
              <span class="osp-saved">
                <Check size={10} />
                saved
              </span>
            </Show>
          </div>
          <div class="osp-row-desc">
            {preset.description || 'Custom subagent preset'}
            <Show when={frontmatterChainCount() > 1 && resolved().source === 'Frontmatter'}>
              {` · ${frontmatterChainCount()} fallback models`}
            </Show>
          </div>
        </div>

        <div class="osp-row-right">
          <Show when={isExplicit()}>
            <button
              type="button"
              class="osp-reset-btn"
              onClick={() => props.onClearPresetModel(presetKey())}
              title={
                props.scope === 'global'
                  ? 'Reset to frontmatter / default'
                  : 'Remove project override'
              }
            >
              <RotateCcw size={11} />
            </button>
          </Show>
          <ModelThinkingPicker
            value={resolved().value}
            models={props.models}
            allowInherit
            ariaLabel={`Model for subagent preset ${preset.name}`}
            onChange={(next) => {
              if (next === null) props.onClearPresetModel(presetKey())
              else props.onSetPresetModel(presetKey(), next)
            }}
          />
        </div>
      </div>
    )
  }

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="subagents"
    >
      <h2 class="osp-section-head">Subagent Models</h2>
      <div class="osp-card">
        <div
          class={`osp-row${visiblePresets().length === 0 && hiddenPresets().length === 0 ? ' osp-row-last' : ''}${props.scope === 'project' && defaultExplicit() !== undefined ? ' osp-row-override' : ''}`}
        >
          <div class="osp-row-left">
            <div class="osp-row-name">
              Default Subagent Model
              <Show when={props.savedKey === 'subagents.defaultModel'}>
                <span class="osp-saved">
                  <Check size={10} />
                  saved
                </span>
              </Show>
              <Show when={props.scope === 'project' && defaultExplicit() !== undefined}>
                <span class="osp-badge-override">override</span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Model and thinking level used by subagents without a preset model or override.
            </div>
          </div>
          <div class="osp-row-right">
            <Show when={defaultExplicit() !== undefined}>
              <button
                type="button"
                class="osp-reset-btn"
                onClick={() => props.onClearDefaultModel()}
                title="Reset to inherit from parent"
              >
                <RotateCcw size={11} />
              </button>
            </Show>
            <ModelThinkingPicker
              value={defaultEffective()}
              models={props.models}
              allowInherit
              ariaLabel="Default subagent model"
              onChange={(next) => {
                if (next === null) props.onClearDefaultModel()
                else props.onSetDefaultModel(next)
              }}
            />
          </div>
        </div>

        <For each={visiblePresets()}>
          {(preset, idx) =>
            renderPresetRow(
              preset,
              () => idx() === visiblePresets().length - 1 && hiddenPresets().length === 0
            )
          }
        </For>

        <Show when={hiddenPresets().length > 0}>
          <div class="osp-row osp-row-last osp-row--stacked">
            <button
              type="button"
              class="osp-collapse-btn"
              onClick={() => setShowHidden((v) => !v)}
              aria-expanded={showHidden() ? 'true' : 'false'}
            >
              <ChevronRight size={12} class={hiddenChevronClass()} />
              <span>{`Hidden presets (${hiddenPresets().length})`}</span>
            </button>
            <Show when={showHidden()}>
              <div class="osp-nested-presets">
                <For each={hiddenPresets()}>
                  {(preset, idx) =>
                    renderPresetRow(preset, () => idx() === hiddenPresets().length - 1)
                  }
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </section>
  )
}
