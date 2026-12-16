import {
  type Component,
  createMemo,
  createStore,
  createTrackedEffect,
  For,
  reconcile,
  Show,
} from 'solid-js'
import { DEFAULT_DISPLAY_PREFERENCES, type DisplayPreferences } from '../../lib/displayPreferences'
import type { SessionHistoryMessage } from '../../lib/ipc'
import type { Message, SystemMessage, ToolCard } from '../../types/session'
import { ExtensionResponseCard } from './ExtensionResponseCard'
import { type LiveActivity, LiveActivityRow } from './LiveActivityRow'
import { MarkdownContent } from './MarkdownContent'
import { MessageActions } from './MessageActions'
import { SystemMsg } from './SystemMessage'
import { isSubagentToolName, ToolCardView } from './ToolCardView'
import {
  buildNarrativeChunks,
  type NarrativeChunk,
  type TaskStatus,
  ThinkingBlock,
  TurnWorklog,
} from './TurnWorklog'
import { UserMessage } from './UserMessage'
import { aggregateUsage, LiveUsageRow, UsageRow, usageTotal } from './usage'

export type AssistantMessageGroupProps = {
  messages: SessionHistoryMessage[]
  agentStreaming: boolean
  onFork?: (id: string) => void
  onFileClick?: (path: string) => void
  onOpenDiff?: (path: string) => void
  onOpenSubSession?: (taskId: string | null) => void
  onCancelTask?: (taskId: string) => Promise<void>
  resolveTaskId?: (card: ToolCard) => string | null
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
  displayPreferences: DisplayPreferences
}

export const AssistantMessageGroup: Component<AssistantMessageGroupProps> = (props) => {
  const lastMsg = createMemo(() => props.messages[props.messages.length - 1])
  const usage = createMemo(() => aggregateUsage(props.messages))
  const totalDurationMs = createMemo(() =>
    props.messages.reduce((s, m) => s + (m.durationMs ?? 0), 0)
  )
  const [chunks, setChunks] = createStore<NarrativeChunk[]>([])
  createTrackedEffect(() => setChunks(reconcile(buildNarrativeChunks(props.messages), 'id')))

  const hasContent = createMemo(() => chunks.length > 0)
  const visibleWorkToolIds = createMemo(() => {
    const ids: string[] = []
    for (const chunk of chunks) {
      if (chunk.kind !== 'work') continue
      for (const segment of chunk.segments) {
        if (segment.kind !== 'rail') continue
        for (const card of segment.cards) ids.push(card.toolCallId)
      }
    }
    return ids
  })
  const shouldShimmerTool = (card: ToolCard) => {
    const ids = visibleWorkToolIds()
    return card.streaming || (props.agentStreaming && card.toolCallId === ids[ids.length - 1])
  }

  const liveActivity = createMemo<LiveActivity | null>(() => {
    if (!props.agentStreaming) return null
    for (let i = props.messages.length - 1; i >= 0; i -= 1) {
      const msg = props.messages[i]
      for (let j = msg.toolCards.length - 1; j >= 0; j -= 1) {
        const card = msg.toolCards[j]
        if (card.toolName === 'update_plan' || !card.streaming) continue
        if (isSubagentToolName(card.toolName)) continue
        return { kind: 'tool', key: card.toolCallId, label: card.toolName }
      }
    }
    const last = lastMsg()
    if (last?.streaming && last.thinking && !last.text) {
      return {
        kind: 'thinking',
        key: `${last.id}:thinking:${props.messages.length}`,
        label: 'Thinking',
      }
    }
    return null
  })

  const getAllText = () =>
    props.messages
      .map((m) => m.text)
      .filter(Boolean)
      .join('\n\n')
  const modelName = createMemo(() => props.messages.find((m) => m.modelName)?.modelName)
  const lastModelName = createMemo(
    () => [...props.messages].reverse().find((m) => m.modelName)?.modelName
  )
  const lastMsgId = createMemo(() => lastMsg()?.id ?? '')

  return (
    <div class="message-row assistant-message-row">
      <div class="assistant-body">
        <For each={chunks}>
          {(chunk) => {
            if (chunk.kind === 'work') {
              const chunkStreaming = createMemo(() => props.agentStreaming && !chunk.followedByText)
              return (
                <TurnWorklog
                  segments={chunk.segments}
                  hasFinalText={chunk.followedByText}
                  durationMs={chunk.durationMs}
                  agentStreaming={chunkStreaming()}
                  preparingToolCount={chunk.preparingToolCount}
                  shouldShimmerTool={shouldShimmerTool}
                  onFileClick={props.onFileClick}
                  onOpenDiff={props.onOpenDiff}
                  onOpenSubSession={props.onOpenSubSession}
                  onCancelTask={props.onCancelTask}
                  resolveTaskId={props.resolveTaskId}
                  resolveTaskStatus={props.resolveTaskStatus}
                  displayPreferences={props.displayPreferences}
                />
              )
            }
            return (
              <MarkdownContent
                text={chunk.content}
                streaming={chunk.streaming}
                onFileClick={props.onFileClick}
              />
            )
          }}
        </For>

        <Show when={liveActivity()}>{(activity) => <LiveActivityRow activity={activity()} />}</Show>

        <Show when={!hasContent() && lastMsg()?.streaming}>
          <div class="typing-dots">
            <For each={[0, 150, 300]}>
              {(delay) => (
                <span class="pulse" style={{ 'animation-delay': `${delay}ms` }}>
                  ·
                </span>
              )}
            </For>
          </div>
        </Show>

        <Show when={usage().input > 0 || usage().output > 0 || usage().total > 0}>
          <UsageRow modelName={modelName()} metrics={usage()} />
        </Show>
        <Show
          when={
            !(usage().input > 0 || usage().output > 0 || usage().total > 0) && lastMsg()?.streaming
          }
        >
          <LiveUsageRow text={props.messages.map((m) => m.text).join('')} modelName={modelName()} />
        </Show>

        <MessageActions
          messageId={lastMsgId()}
          getText={getAllText}
          streaming={lastMsg()?.streaming}
          onFork={props.onFork}
          modelName={lastModelName()}
          durationMs={totalDurationMs()}
        />
      </div>
    </div>
  )
}

type AssistantMessageProps = {
  message: SessionHistoryMessage
  agentStreaming?: boolean
  onFork?: (id: string) => void
  onFileClick?: (path: string) => void
  onOpenDiff?: (path: string) => void
  onOpenSubSession?: (taskId: string | null) => void
  onCancelTask?: (taskId: string) => Promise<void>
  resolveTaskId?: (card: ToolCard) => string | null
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
  displayPreferences: DisplayPreferences
}

export const AssistantMessage: Component<AssistantMessageProps> = (props) => {
  return (
    <div class="message-row assistant-message-row">
      <div class="assistant-header">
        <div class="assistant-avatar-badge">π</div>
        <span class="assistant-name-tag">Pi</span>
      </div>
      <div class="assistant-body">
        <Show when={props.message.thinking}>
          <ThinkingBlock
            text={props.message.thinking ?? ''}
            streaming={props.message.streaming}
            show={props.displayPreferences.showReasoningSummaries}
            onFileClick={props.onFileClick}
          />
        </Show>

        <For each={props.message.toolCards.filter((card) => card.toolName !== 'update_plan')}>
          {(card) => {
            const shimmerActive = createMemo(() => card.streaming || Boolean(props.agentStreaming))
            return (
              <ToolCardView
                card={card}
                shimmerActive={shimmerActive()}
                onFileClick={props.onFileClick}
                onOpenDiff={props.onOpenDiff}
                onOpenSubSession={props.onOpenSubSession}
                onCancelTask={props.onCancelTask}
                resolveTaskId={props.resolveTaskId}
                resolveTaskStatus={props.resolveTaskStatus}
                displayPreferences={props.displayPreferences}
              />
            )
          }}
        </For>

        <Show when={props.message.text}>
          <MarkdownContent
            text={props.message.text}
            streaming={props.message.streaming}
            onFileClick={props.onFileClick}
          />
        </Show>

        <Show
          when={!props.message.text && !props.message.toolCards.length && props.message.streaming}
        >
          <div class="typing-dots">
            <For each={[0, 150, 300]}>
              {(delay) => (
                <span class="pulse" style={{ 'animation-delay': `${delay}ms` }}>
                  ·
                </span>
              )}
            </For>
          </div>
        </Show>

        <Show
          when={
            (props.message.inputTokens ?? 0) > 0 ||
            (props.message.outputTokens ?? 0) > 0 ||
            usageTotal(props.message) > 0
          }
        >
          <UsageRow modelName={props.message.modelName} metrics={aggregateUsage([props.message])} />
        </Show>

        <Show when={props.message.streaming && props.message.text}>
          <LiveUsageRow text={props.message.text} modelName={props.message.modelName} />
        </Show>

        <MessageActions
          messageId={props.message.id}
          getText={() => props.message.text}
          streaming={props.message.streaming}
          onFork={props.onFork}
          modelName={props.message.modelName}
          durationMs={props.message.durationMs}
        />
      </div>
    </div>
  )
}

export function renderMessage(
  message: Message,
  onFork?: (id: string) => void,
  onFileClick?: (path: string) => void,
  displayPreferences: DisplayPreferences = DEFAULT_DISPLAY_PREFERENCES,
  onOpenSubSession?: (taskId: string | null) => void,
  onCancelTask?: (taskId: string) => Promise<void>,
  resolveTaskId?: (card: ToolCard) => string | null,
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
) {
  if (message.role === 'system') return <SystemMsg message={message as SystemMessage} />
  if (message.role === 'extension') return <ExtensionResponseCard message={message} />
  if (message.role === 'user')
    return <UserMessage message={message as SessionHistoryMessage} onFork={onFork} />
  return (
    <AssistantMessage
      message={message as SessionHistoryMessage}
      onFork={onFork}
      onFileClick={onFileClick}
      onOpenSubSession={onOpenSubSession}
      onCancelTask={onCancelTask}
      resolveTaskId={resolveTaskId}
      resolveTaskStatus={resolveTaskStatus}
      displayPreferences={displayPreferences}
    />
  )
}
