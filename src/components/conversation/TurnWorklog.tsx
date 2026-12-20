import type { JSX } from '@solidjs/web'
import { ChevronDown, ChevronRight } from '@/lib/icons'
import {
  type Component,
  createMemo,
  createSignal,
  createTrackedEffect,
  For,
  Show,
  untrack,
} from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import { useAppearanceState } from '../../lib/useAppearanceState'
import type { ToolCard } from '../../types/session'
import { MarkdownContent } from './MarkdownContent'
import { ThinkingBlock } from './ThinkingBlock'
import { ToolCallGroup } from './ToolCallGroup'
import { formatWorkDuration, isWorkChunkFoldable, type Segment } from './worklogChunks'
import { deriveWorklogFocus } from './worklogFocus'
import { resolveToolCardState, summarizeTurnWorklog, type TaskStatus } from './worklogSummary'

export { ThinkingBlock } from './ThinkingBlock'

export {
  buildNarrativeChunks,
  buildSegments,
  formatWorkDuration,
  isWorkChunkFoldable,
  type NarrativeChunk,
  type Segment,
  splitTurnSegments,
} from './worklogChunks'

export type { TaskStatus }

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
  hasStepsTrigger?: boolean
  stepsTrigger?: JSX.Element
  stepsPanel?: JSX.Element
}

export const TurnWorklog: Component<TurnWorklogProps> = (props) => {
  const appearance = useAppearanceState()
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

  const cardState = (card: ToolCard) =>
    resolveToolCardState(card, props.resolveTaskId, props.resolveTaskStatus)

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
        if (cardState(card) === 'error') failed += 1
      }
    }
    return failed
  })

  const foldable = createMemo(() =>
    isWorkChunkFoldable(
      props.segments,
      props.hasFinalText,
      props.displayPreferences.showReasoningSummaries
    )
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
    setExpanded(
      hasRunning() ||
        failedCount() > 0 ||
        !props.hasFinalText ||
        appearance().conversationSteps === 'verbose'
    )
  })

  const streamingViewportActive = createMemo(() => hasRunning() && (!foldable() || expanded()))

  createTrackedEffect(() => {
    const el = bodyEl()
    const active = streamingViewportActive()
    if (!el || !active) {
      el?.classList.remove('has-top-fade')
      if (!active) setStickyBottom(true)
      return
    }
    const stick = () => {
      if (!untrack(stickyBottom)) return
      el.scrollTop = el.scrollHeight
      el.classList.toggle('has-top-fade', el.scrollTop > 4)
    }
    const onScroll = () => {
      el.classList.toggle('has-top-fade', el.scrollTop > 4)
      setStickyBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 12)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    let mo: MutationObserver | undefined
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(stick)
      mo.observe(el, { childList: true, subtree: true, characterData: true })
    }
    stick()
    return () => {
      el.removeEventListener('scroll', onScroll)
      mo?.disconnect()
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
      return ms >= 1_000 ? `${focus} · ${formatWorkDuration(ms)}` : focus
    }
    return summarizeTurnWorklog(visibleSegments(), { durationMs: props.durationMs })
  })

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
        <Show when={foldable() || props.hasStepsTrigger}>
          <div class="turn-worklog-header-row">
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
                <span class={`turn-worklog-label${hasRunning() ? ' shimmer-text' : ''}`}>
                  {summaryLabel()}
                </span>
                <Show when={!hasRunning() && failedCount() > 0}>
                  <span class="worklog-error-pill">{failedCount()} failed</span>
                </Show>
                <span class="turn-worklog-chevron" aria-hidden="true">
                  <Show when={expanded()} fallback={<ChevronRight size={13} />}>
                    <ChevronDown size={13} />
                  </Show>
                </span>
              </button>
              <Show when={hasRunning()}>
                <output class="sr-only" aria-live="polite">
                  {deriveWorklogFocus(visibleSegments(), preparingCount())}
                </output>
              </Show>
            </Show>
            <Show when={props.hasStepsTrigger}>{props.stepsTrigger}</Show>
          </div>
        </Show>
        {props.stepsPanel}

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
                      hideSummary={true}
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
            <Show when={preparingCount() > 0 && !foldable()}>
              <div class="turn-worklog-preparing" role="status" aria-live="polite">
                <span class="live-activity-label">
                  {preparingCount() === 1
                    ? 'Preparing tool call…'
                    : `Preparing tool calls (${preparingCount()})`}
                </span>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
