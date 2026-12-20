import {
  type Component,
  createMemo,
  createSignal,
  createStore,
  createTrackedEffect,
  For,
  reconcile,
  Show,
} from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { SessionHistoryMessage } from '../../lib/ipc'
import type { ToolCard } from '../../types/session'
import { extractLatestChecklist, isChecklistToolCard } from './checklistSteps'
import { type LiveActivity, LiveActivityRow } from './LiveActivityRow'
import { MarkdownContent } from './MarkdownContent'
import { MessageActions } from './MessageActions'
import { StepsListCard, StepsProgressTrigger } from './StepsCard'
import { isSubagentToolName } from './ToolCardView'
import {
  buildNarrativeChunks,
  isWorkChunkFoldable,
  type NarrativeChunk,
  type TaskStatus,
  TurnWorklog,
} from './TurnWorklog'
import { aggregateUsage, LiveUsageRow, UsageRow } from './usage'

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

  const rawChecklist = createMemo(() => extractLatestChecklist(props.messages))
  const activeChecklist = createMemo(() => {
    const snap = rawChecklist()
    return snap && !snap.allDone ? snap : null
  })
  const [stepsUserExpanded, setStepsUserExpanded] = createSignal<boolean | null>(null)
  const stepsExpanded = () =>
    stepsUserExpanded() ?? (props.agentStreaming || Boolean(activeChecklist()?.hasFailed))
  const toggleSteps = () => setStepsUserExpanded(!stepsExpanded())
  const anchorWorkChunkId = createMemo(() => {
    const showThinking = props.displayPreferences.showReasoningSummaries
    for (let i = chunks.length - 1; i >= 0; i -= 1) {
      const chunk = chunks[i]
      if (chunk.kind !== 'work') continue
      const hasVisible = showThinking
        ? chunk.segments.length > 0
        : chunk.segments.some((seg) => seg.kind !== 'thinking')
      if (hasVisible) return chunk.id
    }
    return null
  })
  const hasContent = createMemo(() => chunks.length > 0 || activeChecklist() !== null)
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
    const tail = chunks[chunks.length - 1]
    if (
      tail &&
      tail.kind === 'work' &&
      !tail.followedByText &&
      isWorkChunkFoldable(tail.segments, false, props.displayPreferences.showReasoningSummaries)
    ) {
      return null
    }
    for (let i = props.messages.length - 1; i >= 0; i -= 1) {
      const msg = props.messages[i]
      for (let j = msg.toolCards.length - 1; j >= 0; j -= 1) {
        const card = msg.toolCards[j]
        if (isChecklistToolCard(card) || !card.streaming) continue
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
        <Show when={anchorWorkChunkId() === null ? activeChecklist() : null}>
          {(snapshot) => (
            <div class="turn-worklog">
              <div class="turn-worklog-header-row">
                <StepsProgressTrigger
                  snapshot={snapshot()}
                  expanded={stepsExpanded()}
                  onToggle={toggleSteps}
                />
              </div>
              <Show when={stepsExpanded()}>
                <StepsListCard snapshot={snapshot()} agentStreaming={props.agentStreaming} />
              </Show>
            </div>
          )}
        </Show>

        <For each={chunks}>
          {(chunk) => {
            if (chunk.kind === 'work') {
              const chunkStreaming = createMemo(() => props.agentStreaming && !chunk.followedByText)
              const isStepsAnchor = createMemo(
                () => activeChecklist() !== null && chunk.id === anchorWorkChunkId()
              )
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
                  hasStepsTrigger={isStepsAnchor()}
                  stepsTrigger={
                    <Show when={isStepsAnchor() ? activeChecklist() : null}>
                      {(snapshot) => (
                        <StepsProgressTrigger
                          snapshot={snapshot()}
                          expanded={stepsExpanded()}
                          onToggle={toggleSteps}
                        />
                      )}
                    </Show>
                  }
                  stepsPanel={
                    <Show when={isStepsAnchor() && stepsExpanded() ? activeChecklist() : null}>
                      {(snapshot) => (
                        <StepsListCard
                          snapshot={snapshot()}
                          agentStreaming={props.agentStreaming}
                        />
                      )}
                    </Show>
                  }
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
