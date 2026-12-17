import { Popover as KPopover } from '@kobalte/core/popover'
import { Check, ChevronDown, ChevronRight, Search } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { ModelInfo } from '../../lib/ipc'
import {
  defaultLevelForModel,
  formatThinkingLabel,
  levelsForModel,
  type ModelThinkingValue,
} from '../../lib/modelThinking'
import { ModelThinkingSubmenu } from './ModelThinkingSubmenu'

export { formatThinkingLabel, levelsForModel, type ModelThinkingValue }

export interface ModelThinkingPickerProps {
  value: ModelThinkingValue
  models: readonly ModelInfo[]
  allowInherit?: boolean
  inheritLabel?: string
  placeholder?: string
  disabled?: boolean
  align?: 'left' | 'right'
  ariaLabel?: string
  onChange: (
    next: 'inherit' | { provider: string; modelId: string; thinkingLevel: string } | null
  ) => void
}

export function ModelThinkingPicker(props: ModelThinkingPickerProps) {
  const [open, setOpen] = createSignal(false)
  const [search, setSearch] = createSignal('')
  const [hoveredKey, setHoveredKey] = createSignal<string | null>(null)
  const [submenuSide, setSubmenuSide] = createSignal<'right' | 'left'>('right')
  let triggerRef: HTMLButtonElement | undefined

  const modelKey = (m: Pick<ModelInfo, 'provider' | 'id'>) => `${m.provider}/${m.id}`

  const filteredModels = createMemo(() => {
    const q = search().trim().toLowerCase()
    if (!q) return props.models
    return props.models.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q)
    )
  })

  const selectedModel = createMemo(() => {
    const val = props.value
    if (!val || val === 'inherit') return null
    return props.models.find((m) => m.provider === val.provider && m.id === val.modelId) ?? null
  })

  const hoveredModel = createMemo(() => {
    const key = hoveredKey()
    if (!key) return null
    return filteredModels().find((m) => modelKey(m) === key) ?? null
  })

  const submenuModel = createMemo(() => {
    const m = hoveredModel()
    return m && levelsForModel(m).length > 1 ? m : null
  })

  const triggerLabel = createMemo(() => {
    const val = props.value
    if (val === 'inherit')
      return { primary: props.inheritLabel ?? 'Inherit from parent', effort: '' }
    if (!val) return { primary: props.placeholder ?? 'Select model…', effort: '' }
    const found = selectedModel()
    const primary = found?.name ?? val.modelId
    const effort = val.thinkingLevel ? formatThinkingLabel(val.thinkingLevel) : ''
    return { primary, effort }
  })

  const handleOpenChange = (next: boolean) => {
    if (props.disabled && next) return
    if (next) {
      setSearch('')
      const val = props.value
      setHoveredKey(val && val !== 'inherit' ? `${val.provider}/${val.modelId}` : null)
      if (triggerRef && typeof window !== 'undefined') {
        const rect = triggerRef.getBoundingClientRect()
        const menuRight = props.align === 'left' ? rect.left + 248 : rect.right
        setSubmenuSide(menuRight + 156 > window.innerWidth - 8 ? 'left' : 'right')
      }
    } else {
      setHoveredKey(null)
    }
    setOpen(next)
  }

  const pickModelLevel = (model: ModelInfo, level: string) => {
    props.onChange({ provider: model.provider, modelId: model.id, thinkingLevel: level })
    handleOpenChange(false)
  }

  const isSelectedModel = (model: ModelInfo) => {
    const val = props.value
    return Boolean(
      val && val !== 'inherit' && val.provider === model.provider && val.modelId === model.id
    )
  }

  const isSelectedPair = (model: ModelInfo, level: string) => {
    const val = props.value
    if (!val || val === 'inherit') return false
    return (
      val.provider === model.provider &&
      val.modelId === model.id &&
      (val.thinkingLevel ?? defaultLevelForModel(model)) === level
    )
  }

  const placement = createMemo(() => (props.align === 'left' ? 'bottom-start' : 'bottom-end'))
  const triggerClass = createMemo(() => `mtp-trigger${open() ? ' is-open' : ''}`)

  return (
    <div class="mtp-wrap">
      <KPopover
        open={open()}
        onOpenChange={handleOpenChange}
        modal={false}
        placement={placement()}
        gutter={4}
      >
        <KPopover.Trigger
          ref={triggerRef}
          type="button"
          class={triggerClass()}
          disabled={props.disabled}
          aria-haspopup="listbox"
          aria-label={props.ariaLabel ?? triggerLabel().primary}
        >
          <span class="mtp-trigger-primary">{triggerLabel().primary}</span>
          <Show when={triggerLabel().effort}>
            <span class="mtp-trigger-effort">{triggerLabel().effort}</span>
          </Show>
          <ChevronDown size={11} class="mtp-trigger-chevron" aria-hidden="true" />
        </KPopover.Trigger>

        <KPopover.Portal>
          <KPopover.Content
            class="mtp-popover"
            data-kb-top-layer=""
            aria-label={props.ariaLabel ?? 'Select model and thinking level'}
          >
            <Show when={props.models.length > 6}>
              <div class="mtp-search-wrap">
                <Search size={12} class="mtp-search-icon" aria-hidden="true" />
                <input
                  type="text"
                  class="mtp-search"
                  placeholder="Search models…"
                  value={search()}
                  onInput={(e) => setSearch(e.currentTarget.value)}
                />
              </div>
            </Show>

            <div class="mtp-list" role="listbox">
              <Show when={props.allowInherit && !search().trim()}>
                <button
                  type="button"
                  role="option"
                  aria-selected={props.value === 'inherit' ? 'true' : 'false'}
                  class={`mtp-item${props.value === 'inherit' ? ' is-active' : ''}`}
                  onMouseEnter={() => setHoveredKey(null)}
                  onClick={() => {
                    props.onChange('inherit')
                    handleOpenChange(false)
                  }}
                >
                  <span class="mtp-item-main">
                    <span class="mtp-item-name">{props.inheritLabel ?? 'Inherit from parent'}</span>
                  </span>
                  <Show when={props.value === 'inherit'}>
                    <Check size={12} class="mtp-check" aria-hidden="true" />
                  </Show>
                </button>
                <div class="mtp-divider" />
              </Show>

              <For each={filteredModels()}>
                {(model) => {
                  const key = modelKey(model)
                  const active = () => isSelectedModel(model)
                  const hovered = () => hoveredKey() === key
                  const levels = () => levelsForModel(model)
                  const currentLevel = () => {
                    const val = props.value
                    return active() && val && val !== 'inherit'
                      ? (val.thinkingLevel ?? defaultLevelForModel(model))
                      : defaultLevelForModel(model)
                  }
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={active() ? 'true' : 'false'}
                      class={`mtp-item${active() ? ' is-active' : ''}${hovered() ? ' is-hovered' : ''}`}
                      onMouseEnter={() => setHoveredKey(key)}
                      onFocus={() => setHoveredKey(key)}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowRight') {
                          e.preventDefault()
                          setHoveredKey(key)
                        }
                      }}
                      onClick={() => {
                        if (levels().length <= 1) {
                          pickModelLevel(model, levels()[0] ?? 'off')
                        } else if (hoveredKey() === key) {
                          pickModelLevel(model, currentLevel())
                        } else {
                          setHoveredKey(key)
                        }
                      }}
                    >
                      <span class="mtp-item-main">
                        <span class="mtp-item-name">{model.name}</span>
                        <span class="mtp-item-sub">{model.provider}</span>
                      </span>
                      <Show
                        when={levels().length > 1}
                        fallback={
                          <Show when={active()}>
                            <Check size={12} class="mtp-check" aria-hidden="true" />
                          </Show>
                        }
                      >
                        <ChevronRight size={12} class="mtp-item-arrow" aria-hidden="true" />
                      </Show>
                    </button>
                  )
                }}
              </For>

              <Show when={filteredModels().length === 0}>
                <div class="mtp-empty">No models available</div>
              </Show>
            </div>

            <Show when={submenuModel()}>
              {(m) => (
                <ModelThinkingSubmenu
                  model={m()}
                  side={submenuSide()}
                  isSelected={(level) => isSelectedPair(m(), level)}
                  onSelect={(level) => pickModelLevel(m(), level)}
                />
              )}
            </Show>
          </KPopover.Content>
        </KPopover.Portal>
      </KPopover>
    </div>
  )
}
