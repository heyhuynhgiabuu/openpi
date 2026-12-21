import { Check, ChevronDown, ChevronRight, Plus, SlidersHorizontal, Sparkles } from '@/lib/icons'
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import type { ModelInfo, OpenPiOrchestratorView, SetOrchestrator } from '../../lib/ipc'
import { formatThinkingLabel, levelsForModel } from '../../lib/modelThinking'
import { ProviderIcon } from '../ui/ProviderIcon'
import {
  MOBILE_THINKING_MEDIA_QUERY,
  MobileThinkingChips,
  ModelThinkingFlyout,
} from './ModelThinkingFlyout'
import { OrchestratorPickerRow } from './OrchestratorPickerRow'

const HOVER_CLOSE_DELAY_MS = 180

interface ModelPickerProps {
  modelOpen: boolean
  modelSearch: string
  currentModel: ModelInfo | null
  thinkingLevel: string
  filteredModels: () => ModelInfo[]
  allModels?: readonly ModelInfo[]
  orchestrator?: OpenPiOrchestratorView | null
  onSetOrchestrator?: (payload: SetOrchestrator) => void
  onToggle: () => void
  onSearchChange: (value: string) => void
  onSelectModel: (model: ModelInfo, thinkingLevel?: string) => void
  onThinkingLevel: (level: string) => void
  onConnectProvider: () => void
  onManageModels: () => void
  onClose: () => void
  wrapperRef: (el: HTMLDivElement) => void
}

export function ModelPicker(props: ModelPickerProps) {
  const isCompact = useMediaQuery(MOBILE_THINKING_MEDIA_QUERY)
  const [orchSubmenuOpen, setOrchSubmenuOpen] = createSignal(false)
  const [hoveredPlainModel, setHoveredPlainModel] = createSignal<ModelInfo | null>(null)
  const [plainFlyoutTop, setPlainFlyoutTop] = createSignal(40)
  let dropdownEl: HTMLDivElement | undefined
  let closeTimer: ReturnType<typeof setTimeout> | null = null

  const sameModel = (a: ModelInfo | null | undefined, b: ModelInfo) =>
    a?.id === b.id && a?.provider === b.provider
  const clearCloseTimer = () => {
    if (closeTimer === null) return
    clearTimeout(closeTimer)
    closeTimer = null
  }
  const resetSubmenus = () => {
    clearCloseTimer()
    setOrchSubmenuOpen(false)
    setHoveredPlainModel(null)
  }
  const closePicker = () => {
    resetSubmenus()
    props.onClose()
  }
  const closeThen = (action: () => void) => () => {
    closePicker()
    action()
  }
  onCleanup(clearCloseTimer)
  createEffect(
    () => props.modelOpen,
    (open) => {
      if (!open) resetSubmenus()
    }
  )

  const scheduleCloseSubmenus = () => {
    clearCloseTimer()
    closeTimer = setTimeout(() => {
      setOrchSubmenuOpen(false)
      setHoveredPlainModel(null)
      closeTimer = null
    }, HOVER_CLOSE_DELAY_MS)
  }
  const openOrchSubmenu = () => {
    clearCloseTimer()
    setHoveredPlainModel(null)
    setOrchSubmenuOpen(true)
  }
  const handlePlainModelHover = (model: ModelInfo, rowEl: HTMLElement) => {
    if (isCompact()) return
    clearCloseTimer()
    setOrchSubmenuOpen(false)
    if (levelsForModel(model).length <= 1) {
      setHoveredPlainModel(null)
      return
    }
    setHoveredPlainModel(model)
    if (dropdownEl)
      setPlainFlyoutTop(
        Math.max(4, rowEl.getBoundingClientRect().top - dropdownEl.getBoundingClientRect().top)
      )
  }

  const orchActive = createMemo(() => props.orchestrator?.enabled === true)
  const isSplitExecute = createMemo(
    () => props.orchestrator?.phase === 'execute' && !props.orchestrator?.direct
  )
  const phaseLabel = createMemo(() => (isSplitExecute() ? 'Executing' : 'Orchestrator'))
  const activeOrchSlot = () =>
    isSplitExecute() ? props.orchestrator?.executor : props.orchestrator?.planner
  const triggerProvider = createMemo(() => {
    if (!orchActive()) return props.currentModel?.provider ?? null
    return activeOrchSlot()?.provider ?? props.currentModel?.provider ?? null
  })
  const triggerLabel = createMemo(() => {
    if (!orchActive()) return props.currentModel?.name ?? 'No model'
    const slot = activeOrchSlot()
    return slot?.name ?? props.currentModel?.name ?? slot?.modelId ?? 'Orchestrator'
  })
  const triggerThinking = createMemo(() => {
    if (orchActive()) {
      const slot = activeOrchSlot()
      return slot?.thinkingLevel && slot.thinkingLevel !== 'off'
        ? formatThinkingLabel(slot.thinkingLevel)
        : null
    }
    const model = props.currentModel
    if (!model) return null
    if (levelsForModel(model).length <= 1) return null
    return formatThinkingLabel(props.thinkingLevel)
  })
  const showOrchestratorRow = createMemo(() => {
    if (!props.onSetOrchestrator) return false
    const q = props.modelSearch.trim().toLowerCase()
    return !q || 'orchestrator'.includes(q)
  })
  const submenuModels = createMemo(() => props.allModels ?? props.filteredModels())
  const hoveredPlainLevels = createMemo(() => {
    const model = hoveredPlainModel()
    return model ? levelsForModel(model) : []
  })

  const selectPlainThinking = (model: ModelInfo, level: string) => {
    if (!orchActive() && sameModel(props.currentModel, model)) {
      props.onThinkingLevel(level)
    } else {
      props.onSelectModel(model, level)
    }
    closePicker()
  }

  return (
    <div ref={(el) => props.wrapperRef(el)} class="composer-picker">
      <button type="button" class="composer-tool-btn" onClick={props.onToggle} title="Select model">
        <Show when={orchActive()}>
          <Sparkles size={11} />
          <span
            class="composer-orch-phase-pill"
            data-phase={props.orchestrator?.direct ? 'plan' : props.orchestrator?.phase}
          >
            {phaseLabel()}
          </span>
        </Show>
        <Show when={triggerProvider()}>
          {(provider) => <ProviderIcon provider={provider()} size={12} />}
        </Show>
        <span class="composer-tool-label">{triggerLabel()}</span>
        <Show when={triggerThinking()}>
          {(level) => <span class="composer-tool-thinking">{level()}</span>}
        </Show>
        <ChevronDown size={11} strokeWidth={2} />
      </button>

      <Show when={props.modelOpen}>
        <div
          ref={(el) => {
            dropdownEl = el
          }}
          class="composer-dropdown composer-dropdown-up composer-model-dropdown"
        >
          <div class="cmd-header">
            <div class="cmd-search-wrap">
              <input
                class="cmd-search"
                placeholder="Search models"
                value={props.modelSearch}
                onInput={(e) => props.onSearchChange(e.currentTarget.value)}
              />
            </div>
            <button
              type="button"
              class="cmd-icon-btn"
              title="Connect provider"
              onClick={closeThen(props.onConnectProvider)}
            >
              <Plus size={13} strokeWidth={2} />
            </button>
            <button
              type="button"
              class="cmd-icon-btn"
              title="Manage models"
              onClick={closeThen(props.onManageModels)}
            >
              <SlidersHorizontal size={13} strokeWidth={2} />
            </button>
          </div>

          <Show when={showOrchestratorRow() && props.onSetOrchestrator}>
            {(onSet) => (
              <>
                <OrchestratorPickerRow
                  orchestrator={props.orchestrator ?? null}
                  models={submenuModels()}
                  submenuOpen={orchSubmenuOpen()}
                  onOpenSubmenu={openOrchSubmenu}
                  onCloseSubmenu={() => {
                    clearCloseTimer()
                    setOrchSubmenuOpen(false)
                  }}
                  onScheduleCloseSubmenu={scheduleCloseSubmenus}
                  onCancelCloseSubmenu={clearCloseTimer}
                  onSetOrchestrator={onSet()}
                  onClose={closePicker}
                />
                <div class="composer-drop-divider" aria-hidden="true" />
              </>
            )}
          </Show>

          <MobileThinkingChips
            model={props.currentModel}
            orchActive={orchActive()}
            thinkingLevel={props.thinkingLevel}
            onSelect={selectPlainThinking}
          />

          <div
            class="composer-model-list"
            onMouseLeave={() => {
              if (!isCompact()) scheduleCloseSubmenus()
            }}
          >
            <For each={props.filteredModels()}>
              {(m) => {
                const active = () => !orchActive() && sameModel(props.currentModel, m)
                const hovered = () => sameModel(hoveredPlainModel(), m)
                const hasThinking = () => levelsForModel(m).length > 1
                return (
                  <button
                    type="button"
                    class={`composer-drop-item composer-model-row${active() ? ' is-active' : ''}${hovered() ? ' is-hovered' : ''}`}
                    onMouseEnter={(e) => handlePlainModelHover(m, e.currentTarget)}
                    onFocus={(e) => handlePlainModelHover(m, e.currentTarget)}
                    onClick={() => {
                      props.onSelectModel(m)
                      closePicker()
                    }}
                  >
                    <span class="composer-model-row-main">
                      <ProviderIcon provider={m.provider} size={13} />
                      <span class="composer-drop-name">{m.name}</span>
                      <span class="composer-drop-provider">{m.provider}</span>
                    </span>
                    <span class="composer-model-row-right">
                      <Show when={active() && hasThinking()}>
                        <span class="composer-model-row-thinking">
                          {formatThinkingLabel(props.thinkingLevel)}
                        </span>
                      </Show>
                      <Show when={active()}>
                        <Check size={12} />
                      </Show>
                      <Show when={hasThinking()}>
                        <ChevronRight size={11} class="composer-row-chevron" />
                      </Show>
                    </span>
                  </button>
                )
              }}
            </For>

            <Show when={props.filteredModels().length === 0}>
              <div class="cmd-empty">No models match</div>
            </Show>
          </div>

          <ModelThinkingFlyout
            model={hoveredPlainModel()}
            levels={hoveredPlainLevels()}
            top={plainFlyoutTop()}
            orchActive={orchActive()}
            currentModel={props.currentModel}
            thinkingLevel={props.thinkingLevel}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleCloseSubmenus}
            onSelect={selectPlainThinking}
          />
        </div>
      </Show>
    </div>
  )
}
