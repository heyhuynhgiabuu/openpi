import { CheckCircle2, ExternalLink, Loader2, PanelRight, Square } from '@/lib/icons'
import {
  createMemo,
  createSignal,
  createStore,
  createTrackedEffect,
  For,
  reconcile,
  Show,
} from 'solid-js'
import { useConversationView } from '../../hooks/useConversationView'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { OpenPiSubagentNode, SessionHistoryMessage } from '../../lib/ipc'
import { groupMessages, type RenderItem } from '../conversation/ConversationPane'
import { ExtensionResponseCard } from '../conversation/ExtensionResponseCard'
import { AssistantMessageGroup } from '../conversation/Messages'
import { SystemMsg } from '../conversation/SystemMessage'
import { UserMessage } from '../conversation/UserMessage'
import { isSubagentWorking, subagentDisplayName } from './RightPanelOverview'

export interface SubagentInspectorTabProps {
  childConversationId: number
  activeParentConversationId: number | null
  subagents: readonly OpenPiSubagentNode[]
  displayPreferences: DisplayPreferences
  onSelectSubagent: (childConversationId: number) => void
  onOpenFile: (relPath: string) => void
  onOpenFullView: (childConversationId: number) => void
  onStopSubagent?: (selector: { name?: string; childConversationId?: number }) => Promise<void>
}

export function SubagentInspectorTab(props: SubagentInspectorTabProps) {
  // Never subscribe when the inspected child is already the active main conversation;
  // DurableMainViewManager keys subscriptions by `${sender.id}:${conversationId}`.
  const subscribedId = createMemo(() =>
    props.childConversationId !== props.activeParentConversationId
      ? props.childConversationId
      : null
  )
  const view = useConversationView(subscribedId)

  const inspectableSubagents = createMemo(() =>
    props.subagents.filter((node) => node.childConversationIds.length > 0)
  )
  const workingSubagents = createMemo(() =>
    inspectableSubagents().filter((node) => isSubagentWorking(node))
  )
  const completedSubagents = createMemo(() =>
    inspectableSubagents().filter((node) => !isSubagentWorking(node))
  )
  const activeNode = createMemo(() =>
    props.subagents.find((node) => node.childConversationIds.includes(props.childConversationId))
  )
  const title = createMemo(() => {
    const node = activeNode()
    if (node) return subagentDisplayName(node)
    return view.sessionName() ?? `Subagent #${props.childConversationId}`
  })
  const isWorking = createMemo(() => {
    const node = activeNode()
    return (node ? isSubagentWorking(node) : false) || view.isStreaming()
  })

  const [railOpen, setRailOpen] = createSignal(true)
  const [stopping, setStopping] = createSignal(false)

  const [items, setItems] = createStore<RenderItem[]>([])
  createTrackedEffect(() => {
    setItems(reconcile(groupMessages(view.messages()), 'id'))
  })

  const activeAssistantGroupIdx = createMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const entry = items[i]
      if (!entry) continue
      if (entry.kind === 'assistant-group') return i
      if (entry.message.role === 'user') return -1
    }
    return -1
  })

  const handleStop = async () => {
    if (!props.onStopSubagent || stopping()) return
    const node = activeNode()
    setStopping(true)
    try {
      await props.onStopSubagent({
        childConversationId: props.childConversationId,
        name: node?.name,
      })
    } finally {
      setStopping(false)
    }
  }

  return (
    <div class="subagent-inspector">
      <header class="subagent-inspector-header">
        <div class="subagent-inspector-title-group">
          <Show
            when={isWorking()}
            fallback={<CheckCircle2 size={14} class="rp-overview-done-icon" />}
          >
            <Loader2 size={14} class="rp-overview-spinner" />
          </Show>
          <span class="subagent-inspector-title" title={title()}>
            {title()}
          </span>
          <span class={`subagent-inspector-status${isWorking() ? ' is-working' : ''}`}>
            {isWorking() ? 'Working' : 'Idle'}
          </span>
        </div>

        <div class="subagent-inspector-actions">
          <Show when={activeNode()?.background && isWorking() && props.onStopSubagent}>
            <button
              type="button"
              class="subagent-inspector-btn subagent-inspector-btn--danger"
              disabled={stopping()}
              onClick={() => void handleStop()}
            >
              <Square size={11} />
              <span>{stopping() ? 'Stopping…' : 'Stop'}</span>
            </button>
          </Show>

          <button
            type="button"
            class="subagent-inspector-btn"
            onClick={() => props.onOpenFullView(props.childConversationId)}
            title="Open subagent in full conversation view"
          >
            <ExternalLink size={12} />
            <span>Full View</span>
          </button>

          <Show when={inspectableSubagents().length > 0}>
            <button
              type="button"
              class={`subagent-inspector-icon-btn${railOpen() ? ' is-active' : ''}`}
              aria-label="Toggle subagents list"
              aria-pressed={railOpen() ? 'true' : 'false'}
              title="Toggle subagents list"
              onClick={() => setRailOpen((prev) => !prev)}
            >
              <PanelRight size={14} />
            </button>
          </Show>
        </div>
      </header>

      <div class="subagent-inspector-body">
        <div class="subagent-inspector-stream">
          <Show when={view.hasMoreBefore()}>
            <div class="history-load-more-wrap">
              <button
                type="button"
                class="history-load-more-btn"
                disabled={view.isLoadingOlder()}
                onClick={() => void view.loadOlder()}
              >
                {view.isLoadingOlder() ? 'Loading older messages…' : 'Load older messages'}
              </button>
            </div>
          </Show>

          <Show
            when={items.length > 0}
            fallback={
              <div class="subagent-inspector-empty">
                {subscribedId() === null
                  ? 'Viewing this subagent in the main conversation.'
                  : 'Waiting for subagent output…'}
              </div>
            }
          >
            <div class="subagent-inspector-messages">
              <For each={items}>
                {(item, index) => {
                  if (item.kind === 'assistant-group') {
                    const agentStreaming = createMemo(
                      () => view.isStreaming() && index() === activeAssistantGroupIdx()
                    )
                    return (
                      <AssistantMessageGroup
                        messages={item.messages}
                        agentStreaming={agentStreaming()}
                        onFileClick={props.onOpenFile}
                        displayPreferences={props.displayPreferences}
                      />
                    )
                  }
                  if (item.message.role === 'system') {
                    return <SystemMsg message={item.message} />
                  }
                  if (item.message.role === 'extension') {
                    return <ExtensionResponseCard message={item.message} />
                  }
                  return <UserMessage message={item.message as SessionHistoryMessage} />
                }}
              </For>
            </div>
          </Show>
        </div>

        <Show when={railOpen() && inspectableSubagents().length > 0}>
          <aside class="subagent-inspector-rail" aria-label="Session subagents">
            <Show when={workingSubagents().length > 0}>
              <div class="subagent-inspector-rail-heading">Working</div>
              <For each={workingSubagents()}>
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

            <Show when={completedSubagents().length > 0}>
              <div class="subagent-inspector-rail-heading">Completed</div>
              <For each={completedSubagents()}>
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
                      <CheckCircle2 size={12} class="rp-overview-done-icon" />
                      <span class="subagent-inspector-rail-name">{subagentDisplayName(node)}</span>
                    </button>
                  )
                }}
              </For>
            </Show>
          </aside>
        </Show>
      </div>
    </div>
  )
}
