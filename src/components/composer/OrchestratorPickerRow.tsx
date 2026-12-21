import { Check, ChevronRight, Sparkles } from '@/lib/icons'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { ModelInfo, OpenPiOrchestratorView, SetOrchestrator } from '../../lib/ipc'
import { defaultLevelForModel, formatThinkingLabel, levelsForModel } from '../../lib/modelThinking'
import { ProviderIcon } from '../ui/ProviderIcon'
import { ModelThinkingFlyout } from './ModelThinkingFlyout'

export interface OrchestratorPickerRowProps {
  orchestrator: OpenPiOrchestratorView | null
  models: readonly ModelInfo[]
  submenuOpen: boolean
  onOpenSubmenu: () => void
  onCloseSubmenu: () => void
  onScheduleCloseSubmenu: () => void
  onCancelCloseSubmenu: () => void
  onSetOrchestrator: (payload: SetOrchestrator) => void
  onClose: () => void
}

type ThinkingSettingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

function toThinkingSettingLevel(level: string): ThinkingSettingLevel {
  switch (level) {
    case 'off':
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return level
    default:
      return 'high'
  }
}

export function OrchestratorPickerRow(props: OrchestratorPickerRowProps) {
  const [search, setSearch] = createSignal('')
  const [hoveredModel, setHoveredModel] = createSignal<ModelInfo | null>(null)
  const [thinkingTop, setThinkingTop] = createSignal(0)
  let submenuEl: HTMLDivElement | undefined
  let rowBtnEl: HTMLButtonElement | undefined
  let searchInputEl: HTMLInputElement | undefined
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

  const scheduleCloseIfUnfocused = () => {
    if (!submenuEl?.contains(document.activeElement)) props.onScheduleCloseSubmenu()
  }

  const closeThinkingToModel = () => {
    setHoveredModel(null)
    if (!lastFocusedModelBtn?.isConnected) return
    suppressNextFocusHover = true
    lastFocusedModelBtn.focus()
    suppressNextFocusHover = false
  }

  const active = createMemo(() => props.orchestrator?.enabled === true)
  const plannerName = createMemo(() => {
    const planner = props.orchestrator?.planner
    if (!active() || !planner) return null
    const base = planner.name ?? planner.modelId
    const level = planner.thinkingLevel
    return level && level !== 'off' ? `${base} ${formatThinkingLabel(level)}` : base
  })

  const hoveredLevels = createMemo(() => {
    const model = hoveredModel()
    return model ? levelsForModel(model) : []
  })

  const selectPlannerOverride = (model: ModelInfo, level: string) => {
    props.onSetOrchestrator({
      enabled: true,
      planner: {
        provider: model.provider,
        modelId: model.id,
        thinkingLevel: toThinkingSettingLevel(level),
      },
    })
    setHoveredModel(null)
    props.onClose()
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

  return (
    <div
      class="composer-orch-row-wrap"
      onMouseEnter={() => props.onOpenSubmenu()}
      onMouseLeave={() => scheduleCloseIfUnfocused()}
    >
      <button
        ref={(el) => {
          rowBtnEl = el
        }}
        type="button"
        aria-haspopup="menu"
        aria-expanded={props.submenuOpen && props.models.length > 0 ? 'true' : 'false'}
        class={`composer-drop-item composer-orch-row${active() ? ' is-active' : ''}`}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' && props.models.length > 0) {
            e.preventDefault()
            props.onOpenSubmenu()
            queueMicrotask(() => searchInputEl?.focus())
          }
        }}
        onClick={() => {
          props.onSetOrchestrator({ enabled: true })
          props.onClose()
        }}
      >
        <span class="composer-orch-row-main">
          <Sparkles size={13} class="composer-orch-icon" />
          <span class="composer-drop-name">Orchestrator</span>
          <Show when={plannerName()}>
            {(name) => <span class="composer-orch-row-sub">{name()}</span>}
          </Show>
        </span>
        <span class="composer-orch-row-right">
          <Show when={active()}>
            <Check size={12} />
          </Show>
          <ChevronRight size={12} class="composer-row-chevron" />
        </span>
      </button>

      <Show when={props.submenuOpen && props.models.length > 0}>
        <div
          ref={(el) => {
            submenuEl = el
          }}
          class="composer-orch-submenu"
          role="menu"
          tabindex={-1}
          aria-label="Orchestrator models"
          onMouseEnter={() => props.onCancelCloseSubmenu()}
          onMouseLeave={() => scheduleCloseIfUnfocused()}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            if (thinkingMenuEl?.contains(e.target as Node)) {
              closeThinkingToModel()
            } else {
              props.onCloseSubmenu()
              rowBtnEl?.focus()
            }
          }}
        >
          <div class="composer-orch-search">
            <input
              ref={(el) => {
                searchInputEl = el
              }}
              class="cmd-search"
              placeholder="Search models"
              aria-label="Filter orchestrator models"
              value={search()}
              onFocus={() => props.onCancelCloseSubmenu()}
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
                  active() &&
                  props.orchestrator?.planner.provider === model.provider &&
                  props.orchestrator?.planner.modelId === model.id
                const isHovered = () =>
                  hoveredModel()?.provider === model.provider && hoveredModel()?.id === model.id
                const levels = () => levelsForModel(model)
                const levelHint = () => {
                  if (isCurrentPlanner() && props.orchestrator?.planner.thinkingLevel) {
                    return formatThinkingLabel(props.orchestrator.planner.thinkingLevel)
                  }
                  return levels().length > 1
                    ? formatThinkingLabel(defaultLevelForModel(model))
                    : null
                }
                return (
                  <button
                    type="button"
                    role="menuitem"
                    class={`composer-drop-item composer-model-row${isCurrentPlanner() ? ' is-active' : ''}${isHovered() ? ' is-hovered' : ''}`}
                    onMouseEnter={(e) => handleModelHover(model, e.currentTarget)}
                    onFocus={(e) => {
                      lastFocusedModelBtn = e.currentTarget
                      if (!suppressNextFocusHover) handleModelHover(model, e.currentTarget)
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
                        rowBtnEl?.focus()
                      }
                    }}
                    onClick={() => selectPlannerOverride(model, defaultLevelForModel(model))}
                  >
                    <span class="composer-model-row-main">
                      <ProviderIcon provider={model.provider} size={13} />
                      <span class="composer-drop-name">{model.name}</span>
                      <Show when={levelHint()}>
                        {(hint) => <span class="composer-drop-provider">{hint()}</span>}
                      </Show>
                    </span>
                    <Show when={levels().length > 1}>
                      <ChevronRight size={11} class="composer-row-chevron" />
                    </Show>
                  </button>
                )
              }}
            </For>
            <Show when={filteredModels().length === 0}>
              <div class="cmd-empty">No models match</div>
            </Show>
          </div>

          <ModelThinkingFlyout
            model={hoveredModel()}
            levels={hoveredLevels()}
            top={thinkingTop()}
            className="composer-orch-thinking-menu"
            ariaLabel="Orchestrator thinking level"
            menuRef={(el) => {
              thinkingMenuEl = el
            }}
            isLevelActive={(model, level) =>
              active() &&
              props.orchestrator?.planner.provider === model.provider &&
              props.orchestrator?.planner.modelId === model.id &&
              props.orchestrator?.planner.thinkingLevel === level
            }
            onMouseEnter={() => props.onCancelCloseSubmenu()}
            onMouseLeave={() => scheduleCloseIfUnfocused()}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault()
                e.stopPropagation()
                closeThinkingToModel()
              }
            }}
            onSelect={selectPlannerOverride}
          />
        </div>
      </Show>
    </div>
  )
}
