import { Check, Info, RotateCcw } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import type { ModelInfo, PiSettings } from '../../lib/ipc'
import { levelsForModel } from '../../lib/modelThinking'
import { ModelThinkingPicker, type ModelThinkingValue } from '../ui/ModelThinkingPicker'

export interface OrchestratorSettingsSectionProps {
  scope: 'global' | 'project'
  local: PiSettings
  globalSettings: PiSettings
  models: readonly ModelInfo[]
  savedKey: string | null
  highlighted?: boolean
  onSetValue: (key: string, value: unknown) => void
  onClearValue: (key: string) => void
}

const DEFAULT_CADENCE = 25

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function parseModelSlot(
  raw: unknown
): { provider: string; modelId: string; thinkingLevel?: string } | null {
  const rec = asRecord(raw)
  if (!rec) return null
  if (typeof rec.provider !== 'string' || typeof rec.modelId !== 'string') return null
  if (!rec.provider || !rec.modelId) return null
  return typeof rec.thinkingLevel === 'string' && rec.thinkingLevel
    ? { provider: rec.provider, modelId: rec.modelId, thinkingLevel: rec.thinkingLevel }
    : { provider: rec.provider, modelId: rec.modelId }
}

function parseCadence(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null
  return raw >= 1 && raw <= 200 ? raw : null
}

export function OrchestratorSettingsSection(props: OrchestratorSettingsSectionProps) {
  const localOrch = () => asRecord(props.local.orchestrator)
  const fallbackOrch = () =>
    props.scope === 'project' ? asRecord(props.globalSettings.orchestrator) : undefined

  const plannerExplicit = createMemo(() => parseModelSlot(localOrch()?.planner))
  const plannerValue = createMemo<ModelThinkingValue>(
    () => plannerExplicit() ?? parseModelSlot(fallbackOrch()?.planner)
  )

  const executorExplicit = createMemo(() => parseModelSlot(localOrch()?.executor))
  const executorValue = createMemo<ModelThinkingValue>(
    () => executorExplicit() ?? parseModelSlot(fallbackOrch()?.executor)
  )

  const cadenceExplicit = createMemo(() => parseCadence(localOrch()?.reviewCadence))
  const cadenceValue = createMemo(
    () => cadenceExplicit() ?? parseCadence(fallbackOrch()?.reviewCadence) ?? DEFAULT_CADENCE
  )

  const isCrossProvider = createMemo(() => {
    const p = plannerValue()
    const e = executorValue()
    if (!p || !e || p === 'inherit' || e === 'inherit') return false
    return p.provider !== e.provider
  })

  const isDirectMatch = createMemo(() => {
    const p = plannerValue()
    if (!p || p === 'inherit') return false
    const rawExec = executorValue()
    if (rawExec === 'inherit') return false
    const e = rawExec ?? { provider: p.provider, modelId: p.modelId, thinkingLevel: 'low' }
    if (p.provider !== e.provider || p.modelId !== e.modelId) return false
    const model = props.models.find((m) => m.provider === p.provider && m.id === p.modelId)
    if (model && levelsForModel(model).length <= 1) return true
    return (p.thinkingLevel ?? 'high') === (e.thinkingLevel ?? 'low')
  })

  const resetTitle = () =>
    props.scope === 'global' ? 'Reset to default' : 'Remove project override'

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="orchestrator"
    >
      <h2 class="osp-section-head">Orchestrator Settings</h2>
      <div class="osp-card">
        <div
          class={`osp-row${props.scope === 'project' && plannerExplicit() ? ' osp-row-override' : ''}`}
        >
          <div class="osp-row-left">
            <div class="osp-row-name">
              Orchestrator Model
              <Show when={props.savedKey === 'orchestrator.planner'}>
                <span class="osp-saved">
                  <Check size={10} />
                  saved
                </span>
              </Show>
              <Show when={props.scope === 'project' && plannerExplicit()}>
                <span class="osp-badge-override">override</span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Plans the work, makes design decisions, and reviews execution progress. Pick a
              top-tier model; you can also override per conversation from the model picker.
            </div>
          </div>
          <div class="osp-row-right">
            <Show when={plannerExplicit()}>
              <button
                type="button"
                class="osp-reset-btn"
                onClick={() => props.onClearValue('orchestrator.planner')}
                title={resetTitle()}
                aria-label="Reset orchestrator planner model"
              >
                <RotateCcw size={11} />
              </button>
            </Show>
            <ModelThinkingPicker
              value={plannerValue()}
              models={props.models}
              placeholder="Use session model"
              ariaLabel="Orchestrator planner model and thinking level"
              onChange={(picked) => {
                if (!picked || picked === 'inherit') return
                props.onSetValue('orchestrator.planner', picked)
              }}
            />
          </div>
        </div>

        <div
          class={`osp-row${props.scope === 'project' && executorExplicit() ? ' osp-row-override' : ''}`}
        >
          <div class="osp-row-left">
            <div class="osp-row-name">
              Executor Model
              <Show when={props.savedKey === 'orchestrator.executor'}>
                <span class="osp-saved">
                  <Check size={10} />
                  saved
                </span>
              </Show>
              <Show when={props.scope === 'project' && executorExplicit()}>
                <span class="osp-badge-override">override</span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Carries out the plan: searches, edits, builds, and tests. Pick a faster, cheaper
              model.
            </div>
          </div>
          <div class="osp-row-right">
            <Show when={executorExplicit()}>
              <button
                type="button"
                class="osp-reset-btn"
                onClick={() => props.onClearValue('orchestrator.executor')}
                title={resetTitle()}
                aria-label="Reset orchestrator executor model"
              >
                <RotateCcw size={11} />
              </button>
            </Show>
            <ModelThinkingPicker
              value={executorValue()}
              models={props.models}
              placeholder="Same as planner"
              ariaLabel="Orchestrator executor model and thinking level"
              onChange={(picked) => {
                if (!picked || picked === 'inherit') return
                props.onSetValue('orchestrator.executor', picked)
              }}
            />
          </div>
        </div>

        <div
          class={`osp-row${isCrossProvider() || isDirectMatch() ? '' : ' osp-row-last'}${props.scope === 'project' && cadenceExplicit() !== null ? ' osp-row-override' : ''}`}
        >
          <div class="osp-row-left">
            <div class="osp-row-name">
              Review Cadence
              <Show when={props.savedKey === 'orchestrator.reviewCadence'}>
                <span class="osp-saved">
                  <Check size={10} />
                  saved
                </span>
              </Show>
              <Show when={props.scope === 'project' && cadenceExplicit() !== null}>
                <span class="osp-badge-override">override</span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Execution turns before control automatically returns to the Planner for a review check
              (1–200, default 25).
            </div>
          </div>
          <div class="osp-row-right">
            <Show when={cadenceExplicit() !== null}>
              <button
                type="button"
                class="osp-reset-btn"
                onClick={() => props.onClearValue('orchestrator.reviewCadence')}
                title={resetTitle()}
                aria-label="Reset review cadence"
              >
                <RotateCcw size={11} />
              </button>
            </Show>
            <input
              type="number"
              class="osp-input osp-input-num"
              min={1}
              max={200}
              aria-label="Orchestrator review cadence in turns"
              value={cadenceValue()}
              onInput={(e) => {
                const parsed = Number.parseInt(e.currentTarget.value, 10)
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 200) {
                  props.onSetValue('orchestrator.reviewCadence', parsed)
                }
              }}
            />
          </div>
        </div>

        <Show when={isCrossProvider()}>
          <div class="osp-orch-notice" role="note">
            <Info size={13} />
            <span>
              Planner and Executor use different providers. Cross-provider handoffs cannot share
              prompt-cache prefixes, which may increase input token cost on long runs.
            </span>
          </div>
        </Show>
        <Show when={isDirectMatch()}>
          <div class="osp-orch-notice" role="note">
            <Info size={13} />
            <span>
              Planner and Executor use the same model and thinking level. Orchestrator will run
              directly on that model without hand-off overhead.
            </span>
          </div>
        </Show>
      </div>
    </section>
  )
}
