import { CheckCircle2, CircleAlert, Loader2 } from '@/lib/icons'
import { For, Show } from 'solid-js'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import { isSubagentFailed, subagentDisplayName } from './RightPanelOverview'

export interface SubagentInspectorRailProps {
  childConversationId: number
  working: readonly OpenPiSubagentNode[]
  completed: readonly OpenPiSubagentNode[]
  onSelectSubagent: (childConversationId: number) => void
}

export function SubagentInspectorRail(props: SubagentInspectorRailProps) {
  return (
    <aside class="subagent-inspector-rail" aria-label="Session subagents">
      <Show when={props.working.length > 0}>
        <div class="subagent-inspector-rail-heading">Working</div>
        <For each={props.working}>
          {(node) => {
            const childId = node.childConversationIds[0]
            const active = () => childId === props.childConversationId
            return (
              <button
                type="button"
                class={`subagent-inspector-rail-item${active() ? ' is-active' : ''}`}
                onClick={() => {
                  if (childId !== undefined) props.onSelectSubagent(childId)
                }}
              >
                <Loader2 size={12} class="rp-overview-spinner" />
                <span class="subagent-inspector-rail-name">{subagentDisplayName(node)}</span>
              </button>
            )
          }}
        </For>
      </Show>

      <Show when={props.completed.length > 0}>
        <div class="subagent-inspector-rail-heading">Completed</div>
        <For each={props.completed}>
          {(node) => {
            const childId = node.childConversationIds[0]
            const active = () => childId === props.childConversationId
            const failed = isSubagentFailed(node)
            return (
              <button
                type="button"
                class={`subagent-inspector-rail-item${active() ? ' is-active' : ''}`}
                onClick={() => {
                  if (childId !== undefined) props.onSelectSubagent(childId)
                }}
              >
                <Show
                  when={failed}
                  fallback={<CheckCircle2 size={12} class="rp-overview-done-icon" />}
                >
                  <CircleAlert size={12} class="rp-overview-fail-icon" />
                </Show>
                <span class="subagent-inspector-rail-name">{subagentDisplayName(node)}</span>
              </button>
            )
          }}
        </For>
      </Show>
    </aside>
  )
}
