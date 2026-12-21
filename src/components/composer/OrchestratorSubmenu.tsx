import { ChevronDown, ChevronRight } from '@/lib/icons'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { ModelInfo, OpenPiOrchestratorView } from '../../lib/ipc'
import { defaultLevelForModel, formatThinkingLabel, levelsForModel } from '../../lib/modelThinking'
import { ProviderIcon } from '../ui/ProviderIcon'
import { ModelThinkingFlyout } from './ModelThinkingFlyout'

export interface OrchestratorSubmenuProps {
  compact: boolean
  active: boolean
  orchestrator: OpenPiOrchestratorView | null
  models: readonly ModelInfo[]
  submenuOpen: boolean
  rowBtnEl: () => HTMLButtonElement | undefined
  onSearchInputRef: (el: HTMLInputElement) => void
  onSubmenuRef: (el: HTMLDivElement | undefined) => void
  onCloseSubmenu: () => void
  onScheduleCloseSubmenu: () => void
  onCancelCloseSubmenu: () => void
  onSelectPlanner: (model: ModelInfo, level: string) => void
}

export function OrchestratorSubmenu(props: OrchestratorSubmenuProps) {
  const [search, setSearch] = createSignal('')
  const [hoveredModel, setHoveredModel] = createSignal<ModelInfo | null>(null)
  const [thinkingTop, setThinkingTop] = createSignal(0)
  let submenuEl: HTMLDivElement | undefined
  let thinkingMenuEl: HTMLDivElement | undefined
  let lastFocusedModelBtn: HTMLButtonElement | undefined
  let suppressNextFocusHover = false

  createEffect(
    () => props.submenuOpen,
    (open) => {
      if (!open) {
        setSearch('')
        setHoveredModel(null)
      }
    }
  )

  const filteredModels = createMemo(() => {
    const q = search().trim().toLowerCase()
    if (!q) return props.models
    return props.models.filter(
      (m) => m.name.toLowerCase().includes(q) || m.provider.toLowerCase().includes(q)
    )
  })

  const hoveredLevels = createMemo(() => {
    const model = hoveredModel()
    return model ? levelsForModel(model) : []
  })

  const scheduleCloseIfUnfocused = () => {
    if (props.compact) return
    if (!submenuEl?.contains(document.activeElement)) props.onScheduleCloseSubmenu()
  }

  const closeThinkingToModel = () => {
    setHoveredModel(null)
    if (!lastFocusedModelBtn?.isConnected) return
    suppressNextFocusHover = true
    lastFocusedModelBtn.focus()
    suppressNextFocusHover = false
  }

  const handleModelHover = (model: ModelInfo, rowEl: HTMLElement) => {
    props.onCancelCloseSubmenu()
    setHoveredModel(model)
    if (submenuEl) {
      const top = Math.max(
        0,
        rowEl.getBoundingClientRect().top - submenuEl.getBoundingClientRect().top
      )
      setThinkingTop(top)
    }
  }

  const selectPlanner = (model: ModelInfo, level: string) => {
    setHoveredModel(null)
    props.onSelectPlanner(model, level)
  }

  const toggleThinking = (model: ModelInfo, triggerEl: HTMLButtonElement) => {
    const closing = hoveredModel()?.provider === model.provider && hoveredModel()?.id === model.id
    if (closing) {
      setHoveredModel(null)
      return
    }
    lastFocusedModelBtn = triggerEl
    setHoveredModel(model)
  }

  const renderThinkingFlyout = (
    getModel: () => ModelInfo | null,
    getLevels: () => readonly string[]
  ) => (
    <ModelThinkingFlyout
      model={getModel()}
      levels={getLevels()}
      top={thinkingTop()}
      className="composer-orch-thinking-menu"
      ariaLabel="Orchestrator thinking level"
      menuRef={(el) => {
        thinkingMenuEl = el
      }}
      isLevelActive={(target, level) =>
        props.active &&
        props.orchestrator?.planner.provider === target.provider &&
        props.orchestrator?.planner.modelId === target.id &&
        props.orchestrator?.planner.thinkingLevel === level
      }
      onMouseEnter={() => {
        if (!props.compact) props.onCancelCloseSubmenu()
      }}
      onMouseLeave={() => scheduleCloseIfUnfocused()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          e.stopPropagation()
          closeThinkingToModel()
        }
      }}
      onSelect={selectPlanner}
    />
  )

  return (
    <Show when={props.submenuOpen && props.models.length > 0}>
      <div
        ref={(el) => {
          submenuEl = el
          props.onSubmenuRef(el)
        }}
        class="composer-orch-submenu"
        role="menu"
        tabindex={-1}
        aria-label="Orchestrator models"
        onMouseEnter={() => {
          if (!props.compact) props.onCancelCloseSubmenu()
        }}
        onMouseLeave={() => scheduleCloseIfUnfocused()}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          if (thinkingMenuEl?.contains(e.target as Node)) {
            closeThinkingToModel()
          } else {
            props.onCloseSubmenu()
            props.rowBtnEl()?.focus()
          }
        }}
      >
        <div class="composer-orch-search">
          <input
            ref={(el) => props.onSearchInputRef(el)}
            class="cmd-search"
            placeholder="Search models"
            aria-label="Filter orchestrator models"
            value={search()}
            onFocus={() => {
              if (!props.compact) props.onCancelCloseSubmenu()
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                submenuEl
                  ?.querySelector<HTMLButtonElement>('.composer-orch-submenu-list button')
                  ?.focus()
              }
            }}
            onInput={(e) => {
              setSearch(e.currentTarget.value)
              setHoveredModel(null)
            }}
          />
        </div>
        <div class="composer-orch-submenu-list">
          <For each={filteredModels()}>
            {(model) => {
              const isCurrentPlanner = () =>
                props.active &&
                props.orchestrator?.planner.provider === model.provider &&
                props.orchestrator?.planner.modelId === model.id
              const isHovered = () =>
                hoveredModel()?.provider === model.provider && hoveredModel()?.id === model.id
              const levels = () => levelsForModel(model)
              const levelHint = () => {
                if (isCurrentPlanner() && props.orchestrator?.planner.thinkingLevel) {
                  return formatThinkingLabel(props.orchestrator.planner.thinkingLevel)
                }
                return levels().length > 1 ? formatThinkingLabel(defaultLevelForModel(model)) : null
              }
              return (
                <>
                  <div class={props.compact ? 'composer-orch-model-item' : undefined}>
                    <button
                      type="button"
                      role="menuitem"
                      class={`composer-drop-item composer-model-row${isCurrentPlanner() ? ' is-active' : ''}${isHovered() ? ' is-hovered' : ''}`}
                      onMouseEnter={(e) => {
                        if (!props.compact) handleModelHover(model, e.currentTarget)
                      }}
                      onFocus={(e) => {
                        lastFocusedModelBtn = e.currentTarget
                        if (!props.compact && !suppressNextFocusHover) {
                          handleModelHover(model, e.currentTarget)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowRight' && levels().length > 1) {
                          e.preventDefault()
                          lastFocusedModelBtn = e.currentTarget
                          handleModelHover(model, e.currentTarget)
                          queueMicrotask(() =>
                            thinkingMenuEl?.querySelector<HTMLButtonElement>('button')?.focus()
                          )
                        } else if (e.key === 'ArrowLeft') {
                          e.preventDefault()
                          props.onCloseSubmenu()
                          props.rowBtnEl()?.focus()
                        }
                      }}
                      onClick={() => selectPlanner(model, defaultLevelForModel(model))}
                    >
                      <span class="composer-model-row-main">
                        <ProviderIcon provider={model.provider} size={13} />
                        <span class="composer-drop-name">{model.name}</span>
                        <Show when={levelHint()}>
                          {(hint) => <span class="composer-drop-provider">{hint()}</span>}
                        </Show>
                      </span>
                      <Show when={!props.compact && levels().length > 1}>
                        <ChevronRight size={11} class="composer-row-chevron" />
                      </Show>
                    </button>
                    <Show when={props.compact && levels().length > 1}>
                      <button
                        type="button"
                        class="composer-orch-expand-btn"
                        aria-label={`Thinking levels for ${model.name}`}
                        aria-expanded={isHovered() ? 'true' : 'false'}
                        onClick={(e) => toggleThinking(model, e.currentTarget)}
                      >
                        <Show when={isHovered()} fallback={<ChevronRight size={11} />}>
                          <ChevronDown size={11} />
                        </Show>
                      </button>
                    </Show>
                  </div>
                  <Show when={props.compact && isHovered()}>
                    {renderThinkingFlyout(() => model, levels)}
                  </Show>
                </>
              )
            }}
          </For>
          <Show when={filteredModels().length === 0}>
            <div class="cmd-empty">No models match</div>
          </Show>
        </div>

        <Show when={!props.compact}>{renderThinkingFlyout(hoveredModel, hoveredLevels)}</Show>
      </div>
    </Show>
  )
}
