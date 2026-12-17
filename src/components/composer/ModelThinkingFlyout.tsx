import { Check } from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { ModelInfo } from '../../lib/ipc'
import { formatThinkingLabel } from '../../lib/modelThinking'

export interface ModelThinkingFlyoutProps {
  model: ModelInfo | null
  levels: readonly string[]
  top: number
  orchActive: boolean
  currentModel: ModelInfo | null
  thinkingLevel: string
  onMouseEnter: () => void
  onMouseLeave: () => void
  onSelect: (model: ModelInfo, level: string) => void
}

export function ModelThinkingFlyout(props: ModelThinkingFlyoutProps) {
  return (
    <Show when={props.model && props.levels.length > 1}>
      <div
        class="composer-model-thinking-menu"
        style={{ top: `${props.top}px` }}
        role="menu"
        tabindex={-1}
        aria-label="Thinking level"
        onMouseEnter={() => props.onMouseEnter()}
        onMouseLeave={() => props.onMouseLeave()}
      >
        <For each={props.levels}>
          {(level) => {
            const isCurrentLevel = () => {
              const model = props.model
              return (
                !props.orchActive &&
                model !== null &&
                props.currentModel?.provider === model.provider &&
                props.currentModel?.id === model.id &&
                props.thinkingLevel === level
              )
            }
            return (
              <button
                type="button"
                role="menuitem"
                class={`composer-drop-item composer-thinking-row${isCurrentLevel() ? ' is-active' : ''}`}
                onClick={() => {
                  const model = props.model
                  if (model) props.onSelect(model, level)
                }}
              >
                <span class="composer-drop-name">{formatThinkingLabel(level)}</span>
                <Show when={isCurrentLevel()}>
                  <Check size={11} />
                </Show>
              </button>
            )
          }}
        </For>
      </div>
    </Show>
  )
}
