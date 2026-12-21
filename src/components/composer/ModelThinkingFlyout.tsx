import { Check } from '@/lib/icons'
import { For, Show } from 'solid-js'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import type { ModelInfo } from '../../lib/ipc'
import { formatThinkingLabel, levelsForModel } from '../../lib/modelThinking'

export interface ModelThinkingFlyoutProps {
  model: ModelInfo | null
  levels: readonly string[]
  top: number
  orchActive?: boolean
  currentModel?: ModelInfo | null
  thinkingLevel?: string
  isLevelActive?: (model: ModelInfo, level: string) => boolean
  className?: string
  ariaLabel?: string
  menuRef?: (el: HTMLDivElement) => void
  onKeyDown?: (e: KeyboardEvent) => void
  onMouseEnter: () => void
  onMouseLeave: () => void
  onSelect: (model: ModelInfo, level: string) => void
}

export interface MobileThinkingChipsProps {
  model: ModelInfo | null
  orchActive: boolean
  thinkingLevel: string
  onSelect: (model: ModelInfo, level: string) => void
}

export const MOBILE_THINKING_MEDIA_QUERY = '(max-width: 768px), (hover: none)'

/** Inline touch-friendly thinking selector mounted in the model dropdown on narrow/touch screens. */
export function MobileThinkingChips(props: MobileThinkingChipsProps) {
  const isMobileOrTouch = useMediaQuery(MOBILE_THINKING_MEDIA_QUERY)
  const levels = () =>
    isMobileOrTouch() && props.model && !props.orchActive ? levelsForModel(props.model) : []
  return (
    <Show when={props.model && levels().length > 1 ? props.model : null}>
      {(model) => (
        <div class="composer-mobile-thinking" role="group" aria-label="Thinking level">
          <span class="composer-mobile-thinking-label">Thinking</span>
          <For each={levels()}>
            {(level) => {
              const active = () => props.thinkingLevel === level
              return (
                <button
                  type="button"
                  aria-pressed={active() ? 'true' : 'false'}
                  class={`composer-mobile-thinking-chip${active() ? ' is-active' : ''}`}
                  onClick={() => props.onSelect(model(), level)}
                >
                  {formatThinkingLabel(level)}
                </button>
              )
            }}
          </For>
        </div>
      )}
    </Show>
  )
}

export function ModelThinkingFlyout(props: ModelThinkingFlyoutProps) {
  return (
    <Show when={props.model && props.levels.length > 1}>
      <div
        ref={(el) => props.menuRef?.(el)}
        class={props.className ?? 'composer-model-thinking-menu'}
        style={{ top: `${props.top}px` }}
        role="menu"
        tabindex={-1}
        aria-label={props.ariaLabel ?? 'Thinking level'}
        onMouseEnter={() => props.onMouseEnter()}
        onMouseLeave={() => props.onMouseLeave()}
        onKeyDown={(e) => props.onKeyDown?.(e)}
      >
        <For each={props.levels}>
          {(level) => {
            const isCurrentLevel = () => {
              const model = props.model
              if (!model) return false
              if (props.isLevelActive) return props.isLevelActive(model, level)
              return (
                !props.orchActive &&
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
