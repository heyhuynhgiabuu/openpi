import { Check, ChevronDown, ChevronRight, Sparkles } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import type { ModelInfo, OpenPiOrchestratorView, SetOrchestrator } from '../../lib/ipc'
import { formatThinkingLabel } from '../../lib/modelThinking'
import { MOBILE_THINKING_MEDIA_QUERY } from './ModelThinkingFlyout'
import { OrchestratorSubmenu } from './OrchestratorSubmenu'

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
  const isCompact = useMediaQuery(MOBILE_THINKING_MEDIA_QUERY)
  let submenuEl: HTMLDivElement | undefined
  let rowBtnEl: HTMLButtonElement | undefined
  let searchInputEl: HTMLInputElement | undefined

  const scheduleCloseIfUnfocused = () => {
    if (isCompact()) return
    if (!submenuEl?.contains(document.activeElement)) props.onScheduleCloseSubmenu()
  }

  const active = createMemo(() => props.orchestrator?.enabled === true)
  const plannerName = createMemo(() => {
    const planner = props.orchestrator?.planner
    if (!active() || !planner) return null
    const base = planner.name ?? planner.modelId
    const level = planner.thinkingLevel
    return level && level !== 'off' ? `${base} ${formatThinkingLabel(level)}` : base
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
    props.onClose()
  }

  return (
    <div
      class="composer-orch-row-wrap"
      onMouseEnter={() => {
        if (!isCompact()) props.onOpenSubmenu()
      }}
      onMouseLeave={() => scheduleCloseIfUnfocused()}
    >
      <div class={isCompact() ? 'composer-orch-row-header' : undefined}>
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
            <Show when={!isCompact() || props.models.length === 0}>
              <ChevronRight size={12} />
            </Show>
          </span>
        </button>
        <Show when={isCompact() && props.models.length > 0}>
          <button
            type="button"
            class="composer-orch-expand-btn"
            aria-label="Choose orchestrator planner model"
            aria-expanded={props.submenuOpen ? 'true' : 'false'}
            onClick={() => (props.submenuOpen ? props.onCloseSubmenu() : props.onOpenSubmenu())}
          >
            <Show when={props.submenuOpen} fallback={<ChevronRight size={12} />}>
              <ChevronDown size={12} />
            </Show>
          </button>
        </Show>
      </div>

      <OrchestratorSubmenu
        compact={isCompact()}
        active={active()}
        orchestrator={props.orchestrator}
        models={props.models}
        submenuOpen={props.submenuOpen}
        rowBtnEl={() => rowBtnEl}
        onSearchInputRef={(el) => {
          searchInputEl = el
        }}
        onSubmenuRef={(el) => {
          submenuEl = el
        }}
        onCloseSubmenu={props.onCloseSubmenu}
        onScheduleCloseSubmenu={props.onScheduleCloseSubmenu}
        onCancelCloseSubmenu={props.onCancelCloseSubmenu}
        onSelectPlanner={selectPlannerOverride}
      />
    </div>
  )
}
