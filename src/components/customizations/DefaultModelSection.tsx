import { Check, RotateCcw } from '@/lib/icons'
import { Show } from 'solid-js'
import type { ModelInfo, PiSettings } from '../../lib/ipc'
import { ModelThinkingPicker, type ModelThinkingValue } from '../ui/ModelThinkingPicker'
import { hasNestedKey } from './settingsHelpers'

export interface DefaultModelSectionProps {
  scope: 'global' | 'project'
  local: PiSettings
  globalSettings: PiSettings
  models: readonly ModelInfo[]
  savedKey: string | null
  highlighted?: boolean
  onPick: (picked: { provider: string; modelId: string; thinkingLevel: string }) => void
  onReset: () => void
}

export function DefaultModelSection(props: DefaultModelSectionProps) {
  const isExplicit = () =>
    hasNestedKey(props.local, 'defaultProvider') ||
    hasNestedKey(props.local, 'defaultModel') ||
    hasNestedKey(props.local, 'defaultThinkingLevel')

  const value = (): ModelThinkingValue => {
    const src = props.scope === 'global' || isExplicit() ? props.local : props.globalSettings
    const provider = typeof src.defaultProvider === 'string' ? src.defaultProvider : ''
    const modelId = typeof src.defaultModel === 'string' ? src.defaultModel : ''
    const thinkingLevel =
      typeof src.defaultThinkingLevel === 'string' && src.defaultThinkingLevel
        ? src.defaultThinkingLevel
        : undefined
    if (!provider || !modelId) return null
    return thinkingLevel ? { provider, modelId, thinkingLevel } : { provider, modelId }
  }

  return (
    <section
      class={`osp-section${props.highlighted ? ' is-search-highlight' : ''}`}
      data-setting-section="default-model"
    >
      <h2 class="osp-section-head">Model &amp; Thinking</h2>
      <div class="osp-card">
        <div
          class={`osp-row osp-row-last${props.scope === 'project' && isExplicit() ? ' osp-row-override' : ''}`}
        >
          <div class="osp-row-left">
            <div class="osp-row-name">
              Default Model
              <Show when={props.savedKey === 'defaultModel'}>
                <span class="osp-saved">
                  <Check size={10} />
                  saved
                </span>
              </Show>
              <Show when={props.scope === 'project' && isExplicit()}>
                <span class="osp-badge-override">override</span>
              </Show>
            </div>
            <div class="osp-row-desc">
              Model and thinking level applied when starting new sessions.
            </div>
          </div>
          <div class="osp-row-right">
            <Show when={isExplicit()}>
              <button
                type="button"
                class="osp-reset-btn"
                onClick={() => props.onReset()}
                title={props.scope === 'global' ? 'Reset to Pi default' : 'Remove project override'}
              >
                <RotateCcw size={11} />
              </button>
            </Show>
            <ModelThinkingPicker
              value={value()}
              models={props.models}
              placeholder="Auto (first available)"
              ariaLabel="Default model and thinking level"
              onChange={(picked) => {
                if (!picked || picked === 'inherit') return
                props.onPick(picked)
              }}
            />
          </div>
        </div>
      </div>
    </section>
  )
}
