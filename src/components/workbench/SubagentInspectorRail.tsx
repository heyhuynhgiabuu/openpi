import { CheckCircle2, CircleAlert, Loader2, ShieldAlert } from '@/lib/icons'
import { createMemo, For, Show } from 'solid-js'
import type { ConfirmExtensionUiRequest } from '../../lib/extensionUiStore'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import { isSubagentFailed, subagentDisplayName } from './RightPanelOverview'

export interface SubagentInspectorRailProps {
  childConversationId: number
  working: readonly OpenPiSubagentNode[]
  completed: readonly OpenPiSubagentNode[]
  subagents?: readonly OpenPiSubagentNode[]
  blockedGates?: readonly ConfirmExtensionUiRequest[]
  onSelectSubagent: (childConversationId: number) => void
  onDenyGate?: (gateId: string) => void
}

export function SubagentInspectorRail(props: SubagentInspectorRailProps) {
  const blockedEntries = createMemo(() => {
    const seen = new Set<number>()
    const entries: Array<{ childId: number; label: string; gate: ConfirmExtensionUiRequest }> = []
    const allNodes = props.subagents ?? [...props.working, ...props.completed]
    for (const gate of props.blockedGates ?? []) {
      const childId = gate.context?.conversationId
      if (childId === undefined || seen.has(childId)) continue
      seen.add(childId)
      const node = allNodes.find((entry) => entry.childConversationIds.includes(childId))
      const label = node
        ? subagentDisplayName(node)
        : (gate.context?.subagentName ?? `Subagent #${childId}`)
      entries.push({ childId, label, gate })
    }
    return entries
  })

  return (
    <aside class="subagent-inspector-rail" aria-label="Session subagents">
      <Show when={blockedEntries().length > 0}>
        <div class="subagent-inspector-rail-heading is-attention">Needs attention</div>
        <For each={blockedEntries()}>
          {(entry) => {
            const active = () => entry.childId === props.childConversationId
            return (
              <div class={`subagent-rail-attention-card${active() ? ' is-active' : ''}`}>
                <button
                  type="button"
                  class="subagent-rail-attention-header"
                  title={`${entry.label} — ${entry.gate.title}`}
                  onClick={() => props.onSelectSubagent(entry.childId)}
                >
                  <ShieldAlert size={12} class="subagent-rail-attention-icon" aria-hidden="true" />
                  <span class="subagent-inspector-rail-name">{entry.label}</span>
                </button>
                <div class="subagent-rail-attention-title" title={entry.gate.title}>
                  {entry.gate.title}
                </div>
                <div class="subagent-rail-attention-actions">
                  <button
                    type="button"
                    class="subagent-rail-btn is-review"
                    onClick={() => props.onSelectSubagent(entry.childId)}
                  >
                    Review
                  </button>
                  <Show when={props.onDenyGate}>
                    <button
                      type="button"
                      class="subagent-rail-btn is-deny"
                      onClick={(event) => {
                        event.stopPropagation()
                        props.onDenyGate?.(entry.gate.id)
                      }}
                    >
                      Deny
                    </button>
                  </Show>
                </div>
              </div>
            )
          }}
        </For>
      </Show>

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
