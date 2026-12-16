import { ChevronDown, ChevronRight } from '@/lib/icons'
import { type Component, createMemo, createSignal, createTrackedEffect, For, Show } from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { ToolCard } from '../../types/session'
import { MarkdownContent } from './MarkdownContent'
import { ToolCallGroup } from './ToolCallGroup'
import { formatWorkDuration, type Segment } from './worklogChunks'
import { deriveWorklogFocus } from './worklogFocus'

export {
  buildNarrativeChunks,
  buildSegments,
  formatWorkDuration,
  type NarrativeChunk,
  type Segment,
  splitTurnSegments,
} from './worklogChunks'

export type TaskStatus = 'running' | 'done' | 'error'

export function ThinkingBlock(props: {
  text: string
  streaming?: boolean
  durationMs?: number
  show: boolean
  onFileClick?: (path: string) => void
}) {
  const [elapsedMs, setElapsedMs] = createSignal(0)
  createTrackedEffect(() => {
    if (!props.streaming || !props.show) return
    const startedAt = Date.now()
    setElapsedMs(0)
    const tick = setInterval(() => setElapsedMs(Date.now() - startedAt), 1_000)
    return () => clearInterval(tick)
  })

  const heading = createMemo(() => {
    const ms = elapsedMs()
    if (props.streaming) {
      return ms >= 1_000 ? `Thinking for ${formatWorkDuration(ms)}` : 'Thinking…'
    }
    const thinkingMs = props.durationMs ?? (ms >= 1_000 ? ms : undefined)
    if (thinkingMs !== undefined && thinkingMs > 0) {
      return `Thought for ${formatWorkDuration(thinkingMs)}`
    }
    return 'Thought'
  })

  return (
    <Show when={props.show}>
      <details class={`thinking-block${props.streaming ? ' is-streaming' : ' is-complete'}`}>
        <summary class="thinking-summary">
          <span>{heading()}</span>
          <ChevronRight size={13} class="thinking-chevron" aria-hidden="true" />
        </summary>
        <div class="thinking-body">
          <MarkdownContent
            text={props.text}
            streaming={props.streaming}
            onFileClick={props.onFileClick}
          />
        </div>
      </details>
    </Show>
  )
}

export interface TurnWorklogProps {
  segments: Segment[]
  hasFinalText: boolean
  durationMs: number
  agentStreaming: boolean
  preparingToolCount?: number
  shouldShimmerTool: (card: ToolCard) => boolean
  onFileClick?: (path: string) => void
  onOpenDiff?: (path: string) => void
  onOpenSubSession?: (taskId: string | null) => void
  onCancelTask?: (taskId: string) => Promise<void>
  resolveTaskId?: (card: ToolCard) => string | null
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
  displayPreferences: DisplayPreferences
}

export const TurnWorklog: Component<TurnWorklogProps> = (props) => {
  const visibleSegments = createMemo(() =>
    props.displayPreferences.showReasoningSummaries
      ? props.segments
      : props.segments.filter((seg) => seg.kind !== 'thinking')
  )

  const toolCount = createMemo(() => {
    let total = 0
    for (const seg of visibleSegments()) {
      if (seg.kind === 'rail') total += seg.cards.length
    }
    return total
  })

  const hasRunning = createMemo(
    () =>
      props.agentStreaming ||
      visibleSegments().some(
        (seg) =>
          (seg.kind === 'rail' && seg.cards.some((c) => c.streaming)) ||
          (seg.kind !== 'rail' && seg.streaming)
      )
  )

  const failedCount = createMemo(() => {
    let failed = 0
    for (const seg of visibleSegments()) {
      if (seg.kind !== 'rail') continue
      for (const card of seg.cards) {
        if (card.isError) failed += 1
      }
    }
    return failed
  })

  const foldable = createMemo(
    () => visibleSegments().length > 0 && (props.hasFinalText || toolCount() >= 2)
  )

  const [userToggled, setUserToggled] = createSignal(false)
  const [expanded, setExpanded] = createSignal(true)
  const [liveElapsedMs, setLiveElapsedMs] = createSignal(0)
  const [bodyEl, setBodyEl] = createSignal<HTMLDivElement | undefined>(undefined)
  const [stickyBottom, setStickyBottom] = createSignal(true)

  createTrackedEffect(() => {
    if (!hasRunning()) return
    const startedAt = Date.now()
    setLiveElapsedMs(0)
    const tick = setInterval(() => setLiveElapsedMs(Date.now() - startedAt), 1_000)
    return () => clearInterval(tick)
  })

  createTrackedEffect(() => {
    if (userToggled()) return
    if (!foldable()) {
      setExpanded(true)
      return
    }
    setExpanded(hasRunning() || failedCount() > 0 || !props.hasFinalText)
  })

  createTrackedEffect(() => {
    const el = bodyEl()
    const streamingViewport = hasRunning() && (!foldable() || expanded())
    if (!el || !streamingViewport) {
      el?.classList.remove('has-top-fade')
      return
    }
    const syncTopFade = () => {
      el.classList.toggle('has-top-fade', el.scrollTop > 4)
      const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 12
      setStickyBottom(nearBottom)
    }
    el.addEventListener('scroll', syncTopFade, { passive: true })
    syncTopFade()
    return () => {
      el.removeEventListener('scroll', syncTopFade)
      el.classList.remove('has-top-fade')
    }
  })

  createTrackedEffect(() => {
    const el = bodyEl()
    if (!el || !hasRunning() || !stickyBottom()) return
    void visibleSegments().length
    void toolCount()
    el.scrollTop = el.scrollHeight
    el.classList.toggle('has-top-fade', el.scrollTop > 4)
  })

  const preparingCount = () => props.preparingToolCount ?? 0
  const showPreparingOnly = () => visibleSegments().length === 0 && preparingCount() > 0

  const summaryLabel = createMemo(() => {
    if (hasRunning()) {
      const focus = deriveWorklogFocus(visibleSegments(), preparingCount())
      const ms = liveElapsedMs()
      return ms >= 1_000 ? `${focus} ${formatWorkDuration(ms)}` : focus
    }
    const dur =
      props.durationMs > 0 ? `Worked for ${formatWorkDuration(props.durationMs)}` : 'Worked'
    const failed = failedCount()
    return failed > 0 ? `${dur} · ${failed} failed` : dur
  })
  const hideNestedGroupSummary = createMemo(() => visibleSegments().length === 1 && foldable())

  return (
    <Show
      when={visibleSegments().length > 0}
      fallback={
        <Show when={showPreparingOnly()}>
          <div class="turn-worklog-preparing" role="status" aria-live="polite">
            <span class="live-activity-label">
              {preparingCount() === 1
                ? 'Preparing tool call…'
                : `Preparing tool calls (${preparingCount()})`}
            </span>
          </div>
        </Show>
      }
    >
      <div class="turn-worklog">
        <Show when={foldable()}>
          <button
            type="button"
            class={`turn-worklog-toggle${failedCount() > 0 ? ' has-error' : ''}`}
            aria-expanded={expanded() ? 'true' : 'false'}
            onClick={() => {
              setUserToggled(true)
              setExpanded((prev) => !prev)
            }}
          >
            <span class="turn-worklog-label">{summaryLabel()}</span>
            <span class="turn-worklog-chevron" aria-hidden="true">
              <Show when={expanded()} fallback={<ChevronRight size={13} />}>
                <ChevronDown size={13} />
              </Show>
            </span>
          </button>
        </Show>

        <Show when={!foldable() || expanded()}>
          <div
            ref={setBodyEl}
            class={`turn-worklog-body${hasRunning() ? ' is-streaming-viewport' : ''}`}
          >
            <For each={visibleSegments()}>
              {(segment) => {
                if (segment.kind === 'rail') {
                  return (
                    <ToolCallGroup
                      cards={segment.cards}
                      groupStreaming={props.agentStreaming}
                      hasFinalText={props.hasFinalText}
                      hideSummary={hideNestedGroupSummary()}
                      shouldShimmerTool={props.shouldShimmerTool}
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
                if (segment.kind === 'thinking') {
                  return (
                    <ThinkingBlock
                      text={segment.content}
                      streaming={segment.streaming}
                      durationMs={segment.durationMs}
                      show={props.displayPreferences.showReasoningSummaries}
                      onFileClick={props.onFileClick}
                    />
                  )
                }
                return (
                  <MarkdownContent
                    text={segment.content}
                    streaming={segment.streaming}
                    onFileClick={props.onFileClick}
                  />
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}
