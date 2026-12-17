import { Check } from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { ModelInfo } from '../../lib/ipc'
import { formatThinkingLabel, levelsForModel } from '../../lib/modelThinking'

export interface ModelThinkingSubmenuProps {
  model: ModelInfo
  side: 'left' | 'right'
  isSelected: (level: string) => boolean
  onSelect: (level: string) => void
}

export function ModelThinkingSubmenu(props: ModelThinkingSubmenuProps) {
  return (
    <div
      class={`mtp-submenu${props.side === 'left' ? ' is-left' : ' is-right'}`}
      role="menu"
      aria-label={`Thinking levels for ${props.model.name}`}
    >
      <div class="mtp-submenu-head">{props.model.name}</div>
      <For each={levelsForModel(props.model)}>
        {(level) => (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={props.isSelected(level) ? 'true' : 'false'}
            class={`mtp-submenu-item${props.isSelected(level) ? ' is-active' : ''}`}
            onClick={() => props.onSelect(level)}
          >
            <span>{formatThinkingLabel(level)}</span>
            <Show when={props.isSelected(level)}>
              <Check size={12} class="mtp-check" aria-hidden="true" />
            </Show>
          </button>
        )}
      </For>
    </div>
  )
}
