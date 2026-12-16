import { CircleAlert, Loader2, PanelRight, Square } from '@/lib/icons'
import { Show } from 'solid-js'

export interface SubagentInspectorHeaderProps {
  title: string
  titleTooltip: string
  isWorking: boolean
  isFailed: boolean
  isBackground: boolean
  canStop: boolean
  stopping: boolean
  isFullView: boolean
  hasRail: boolean
  railOpen: boolean
  onStop: () => void
  onToggleFullView: () => void
  onToggleRail: () => void
}

export function SubagentInspectorHeader(props: SubagentInspectorHeaderProps) {
  return (
    <header class="subagent-inspector-header">
      <div class="subagent-inspector-title-group">
        <Show when={props.isWorking}>
          <Loader2 size={14} class="rp-overview-spinner" aria-hidden="true" />
        </Show>
        <Show when={props.isFailed}>
          <CircleAlert size={14} class="rp-overview-fail-icon" aria-hidden="true" />
        </Show>
        <span class="subagent-inspector-title" title={props.titleTooltip}>
          {props.title}
        </span>
        <Show when={props.isBackground}>
          <span class="rp-overview-bg-pill">bg</span>
        </Show>
      </div>

      <div class="subagent-inspector-actions">
        <Show when={props.canStop}>
          <button
            type="button"
            class="subagent-inspector-btn subagent-inspector-btn--danger"
            disabled={props.stopping}
            onClick={props.onStop}
          >
            <Square size={11} />
            <span>{props.stopping ? 'Stopping…' : 'Stop'}</span>
          </button>
        </Show>

        <button
          type="button"
          class="subagent-inspector-btn subagent-inspector-btn--ghost"
          onClick={props.onToggleFullView}
          title={
            props.isFullView
              ? 'Return subagent inspector to split view'
              : 'Expand subagent inspector to full view'
          }
        >
          <span>{props.isFullView ? 'Split View' : 'Full View'}</span>
        </button>

        <Show when={props.hasRail}>
          <button
            type="button"
            class={`subagent-inspector-icon-btn${props.railOpen ? ' is-active' : ''}`}
            aria-label="Toggle subagents list"
            aria-pressed={props.railOpen ? 'true' : 'false'}
            title="Toggle subagents list"
            onClick={props.onToggleRail}
          >
            <PanelRight size={14} />
          </button>
        </Show>
      </div>
    </header>
  )
}
