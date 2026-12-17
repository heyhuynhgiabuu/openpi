import { ChevronDown } from '@/lib/icons'
import { For, Show } from 'solid-js'
import { formatThinkingLabel } from '../../lib/modelThinking'
import { THINKING_LEVELS } from './helpers'

interface ThinkingPickerProps {
  thinkingOpen: boolean
  thinkingLevel: string
  thinkingLevels?: readonly string[]
  onToggle: () => void
  onSelect: (level: string) => void
  onClose: () => void
  wrapperRef: (el: HTMLDivElement) => void
}

export function ThinkingPicker(props: ThinkingPickerProps) {
  const levels = () =>
    props.thinkingLevels && props.thinkingLevels.length > 0 ? props.thinkingLevels : THINKING_LEVELS
  return (
    <div ref={(el) => props.wrapperRef(el)} class="composer-picker">
      <button
        type="button"
        class="composer-tool-btn"
        onClick={props.onToggle}
        title="Thinking level"
      >
        <span class="composer-tool-label">{formatThinkingLabel(props.thinkingLevel)}</span>
        <ChevronDown size={11} strokeWidth={2} />
      </button>

      <Show when={props.thinkingOpen}>
        <div class="composer-dropdown composer-dropdown-up">
          <For each={levels()}>
            {(level) => (
              <button
                type="button"
                class={`composer-drop-item ${props.thinkingLevel === level ? 'is-active' : ''}`}
                onClick={() => {
                  props.onSelect(level)
                  props.onClose()
                }}
              >
                <span class="composer-drop-name">{formatThinkingLabel(level)}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
