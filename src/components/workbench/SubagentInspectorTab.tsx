import {
  createMemo,
  createSignal,
  createStore,
  createTrackedEffect,
  For,
  Match,
  reconcile,
  Show,
  Switch,
} from 'solid-js'
import { useConversationView } from '../../hooks/useConversationView'
import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import {
  blockedSubagentIdSet,
  inlineSubagentGatesForRoot,
  useExtensionUiStore,
} from '../../lib/extensionUiStore'
import type { OpenPiSubagentNode, SendSubagentMessageResult } from '../../lib/ipc'
import { groupMessages, type RenderItem } from '../conversation/ConversationPane'
import { ExtensionResponseCard } from '../conversation/ExtensionResponseCard'
import { AssistantMessageGroup } from '../conversation/Messages'
import { SystemMsg } from '../conversation/SystemMessage'
import { UserMessage } from '../conversation/UserMessage'
import {
  capitalizeSubagentName,
  isSubagentWorking,
  subagentDisplayName,
} from '../../lib/subagentDisplay'
import { SubagentComposer } from './SubagentComposer'
import { SubagentInlineGateCard } from './SubagentInlineGateCard'
import { SubagentInspectorRail } from './SubagentInspectorRail'
import { SubagentPromptCard } from './SubagentPromptCard'

export interface SubagentInspectorTabProps {
  childConversationId: number
  activeParentConversationId: number | null
  subagents: readonly OpenPiSubagentNode[]
  displayPreferences: DisplayPreferences
  railOpen?: boolean
  onSelectSubagent: (childConversationId: number) => void
  onOpenFile: (relPath: string) => void
  onOpenDiff?: (relPath: string) => void
  onStopSubagent?: (selector: { name?: string; childConversationId?: number }) => Promise<void>
  onSendMessage?: (
    childConversationId: number,
    message: string,
    mode: 'steer' | 'followUp'
  ) => Promise<SendSubagentMessageResult>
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
  const uiStore = useExtensionUiStore()

  const blockedGatesForRoot = createMemo(() =>
    inlineSubagentGatesForRoot(uiStore.queue(), props.activeParentConversationId)
  )
  const activeChildGates = createMemo(() =>
    blockedGatesForRoot().filter((req) => req.context?.conversationId === props.childConversationId)
  )
  const blockedChildIds = createMemo(() => blockedSubagentIdSet(blockedGatesForRoot()))
  const isBlockedNode = (node: OpenPiSubagentNode) =>
    node.childConversationIds.some((id) => blockedChildIds().has(id))
  const inspectableSubagents = createMemo(() =>
    props.subagents.filter((node) => node.childConversationIds.length > 0)
  )
  const workingSubagents = createMemo(() =>
    inspectableSubagents().filter((node) => isSubagentWorking(node) && !isBlockedNode(node))
  )
  const completedSubagents = createMemo(() =>
    inspectableSubagents().filter((node) => !isSubagentWorking(node) && !isBlockedNode(node))
  )
  const activeNode = createMemo(() =>
    props.subagents.find((node) => node.childConversationIds.includes(props.childConversationId))
  )
  const title = createMemo(() => {
    const node = activeNode()
    if (node) return subagentDisplayName(node)
    const sessionName = view.sessionName()
    return sessionName
      ? capitalizeSubagentName(sessionName)
      : `Subagent #${props.childConversationId}`
  })
  const isWorking = createMemo(() => {
    const node = activeNode()
    return (node ? isSubagentWorking(node) : false) || view.isStreaming()
  })
  const canMessage = createMemo(() =>
    Boolean(activeNode()?.background && activeNode()?.status !== 'stopped')
  )
  const disabledReason = createMemo(() => {
    const node = activeNode()
    if (node?.status === 'stopped') return 'Subagent stopped'
    return node && !node.background ? 'Foreground subagent' : 'Subagent transcript'
  })

  const [stoppingId, setStoppingId] = createSignal<number | null>(null)
  const [stopError, setStopError] = createSignal<string | null>(null)
  const stopping = () => stoppingId() === props.childConversationId

  const [items, setItems] = createStore<RenderItem[]>([])
  createTrackedEffect(() => {
    setItems(reconcile(groupMessages(view.messages()), 'id'))
  })
  createTrackedEffect(() => {
    void props.childConversationId
    setStopError(null)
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
    const targetId = props.childConversationId
    if (!props.onStopSubagent || stoppingId() === targetId) return
    const node = activeNode()
    if (!window.confirm(`Stop background subagent "${title()}"?`)) return
    setStoppingId(targetId)
    setStopError(null)
    try {
      await props.onStopSubagent({ childConversationId: targetId, name: node?.name })
    } catch (err) {
      if (props.childConversationId === targetId) {
        setStopError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (stoppingId() === targetId) setStoppingId(null)
    }
  }

  const handleOpenNestedSubagent = (sessionRef: string | null) => {
    const nextId = parseDurableConversationId(sessionRef)
    if (nextId !== null) props.onSelectSubagent(nextId)
  }

  const canStop = createMemo(() =>
    Boolean(activeNode()?.background && activeNode()?.status !== 'stopped' && props.onStopSubagent)
  )

  return (
    <div class="subagent-inspector">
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
                {(item, index) => (
                  <Switch>
                    <Match when={item.kind === 'assistant-group' ? item : false}>
                      {(group) => {
                        const agentStreaming = createMemo(
                          () => view.isStreaming() && index() === activeAssistantGroupIdx()
                        )
                        return (
                          <AssistantMessageGroup
                            messages={group().messages}
                            agentStreaming={agentStreaming()}
                            onFileClick={props.onOpenFile}
                            onOpenDiff={props.onOpenDiff}
                            onOpenSubSession={handleOpenNestedSubagent}
                            displayPreferences={props.displayPreferences}
                          />
                        )
                      }}
                    </Match>
                    <Match
                      when={
                        item.kind !== 'assistant-group' && item.message.role === 'system'
                          ? item.message
                          : false
                      }
                    >
                      {(msg) => <SystemMsg message={msg()} />}
                    </Match>
                    <Match
                      when={
                        item.kind !== 'assistant-group' && item.message.role === 'extension'
                          ? item.message
                          : false
                      }
                    >
                      {(msg) => <ExtensionResponseCard message={msg()} />}
                    </Match>
                    <Match
                      when={
                        item.kind !== 'assistant-group' &&
                        item.message.role !== 'system' &&
                        item.message.role !== 'extension'
                          ? item.message
                          : false
                      }
                    >
                      {(msg) => (
                        <Show
                          when={!view.hasMoreBefore() && index() === 0 && !msg().images?.length}
                          fallback={<UserMessage message={msg()} />}
                        >
                          <SubagentPromptCard text={msg().text} onFileClick={props.onOpenFile} />
                        </Show>
                      )}
                    </Match>
                  </Switch>
                )}
              </For>
            </div>
          </Show>
        </div>

        <Show
          when={
            Boolean(props.railOpen) &&
            (inspectableSubagents().length > 0 || blockedGatesForRoot().length > 0)
          }
        >
          <SubagentInspectorRail
            childConversationId={props.childConversationId}
            working={workingSubagents()}
            completed={completedSubagents()}
            subagents={props.subagents}
            blockedGates={blockedGatesForRoot()}
            onSelectSubagent={props.onSelectSubagent}
            onDenyGate={(gateId) => uiStore.respondById(gateId, { confirmed: false })}
          />
        </Show>
      </div>

      <Show when={activeChildGates()[0]} keyed>
        {(gate) => (
          <SubagentInlineGateCard
            request={gate}
            queuedCount={activeChildGates().length}
            onConfirm={(confirmed, rememberScope) =>
              uiStore.respondById(
                gate.id,
                rememberScope ? { confirmed, rememberScope } : { confirmed }
              )
            }
            onCancel={() => uiStore.dismissById(gate.id)}
          />
        )}
      </Show>

      <Show when={stopError()}>{(msg) => <div class="subagent-composer-error">{msg()}</div>}</Show>
      <Show when={props.childConversationId} keyed>
        {(childId) => (
          <SubagentComposer
            childConversationId={childId}
            label={title()}
            preset={activeNode()?.preset}
            canMessage={canMessage()}
            isWorking={isWorking()}
            canStop={canStop()}
            stopping={stopping()}
            disabledReason={disabledReason()}
            onStop={() => void handleStop()}
            onSendMessage={props.onSendMessage}
          />
        )}
      </Show>
    </div>
  )
}
