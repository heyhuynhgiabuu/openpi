import { ChevronDown, ChevronRight } from '@/lib/icons'
import { type Component, createMemo, createSignal, createTrackedEffect, For, Show } from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { SessionHistoryMessage } from '../../lib/ipc'
import type { ToolCard } from '../../types/session'
import { MarkdownContent } from './MarkdownContent'
import { ToolCallGroup } from './ToolCallGroup'

export type TaskStatus = 'running' | 'done' | 'error'

export type Segment =
  | { kind: 'rail'; cards: ToolCard[]; id: string }
  | { kind: 'thinking'; content: string; streaming?: boolean; id: string }
  | { kind: 'text'; content: string; streaming?: boolean; id: string }

export function formatWorkDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

export function buildSegments(messages: SessionHistoryMessage[]): Segment[] {
  const segs: Segment[] = []
  let rail: ToolCard[] = []
  let railAnchorId: string | undefined

  for (const msg of messages) {
    if (msg.thinking) {
      if (rail.length > 0) {
        segs.push({ kind: 'rail', cards: [...rail], id: `rail-${railAnchorId}` })
        rail = []
        railAnchorId = undefined
      }
      segs.push({
        kind: 'thinking',
        content: msg.thinking,
        streaming: msg.streaming,
        id: `${msg.id}:thinking`,
      })
    }
    const inlineToolCards = msg.toolCards.filter((card) => card.toolName !== 'update_plan')
    if (inlineToolCards.length > 0) {
      if (railAnchorId === undefined) railAnchorId = inlineToolCards[0].toolCallId
      rail.push(...inlineToolCards)
    }
    if (msg.text) {
      if (rail.length > 0) {
        segs.push({ kind: 'rail', cards: [...rail], id: `rail-${railAnchorId}` })
        rail = []
        railAnchorId = undefined
      }
      segs.push({ kind: 'text', content: msg.text, streaming: msg.streaming, id: msg.id })
    }
  }

  if (rail.length > 0) segs.push({ kind: 'rail', cards: rail, id: `rail-${railAnchorId}` })
  return segs
}

export function splitTurnSegments(segments: readonly Segment[]): {
  workSegments: Segment[]
  finalText: Extract<Segment, { kind: 'text' }> | null
} {
  const last = segments[segments.length - 1]
  if (last && last.kind === 'text') {
    return { workSegments: segments.slice(0, -1), finalText: last }
  }
  return { workSegments: [...segments], finalText: null }
}

export function ThinkingBlock(props: {
  text: string
  streaming?: boolean
  show: boolean
  onFileClick?: (path: string) => void
}) {
  return (
    <Show when={props.show}>
      <div class={`thinking-block${props.streaming ? ' is-streaming' : ' is-complete'}`}>
        <div class="thinking-body">
          <MarkdownContent
            text={props.text}
            streaming={props.streaming}
            onFileClick={props.onFileClick}
          />
        </div>
      </div>
    </Show>
  )
}

export interface TurnWorklogProps {
  segments: Segment[]
  hasFinalText: boolean
  durationMs: number
  agentStreaming: boolean
  shouldShimmerTool: (card: ToolCard) => boolean
  onFileClick?: (path: string) => void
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

  createTrackedEffect(() => {
    if (userToggled()) return
    if (!foldable()) {
      setExpanded(true)
      return
    }
    setExpanded(hasRunning() || failedCount() > 0 || !props.hasFinalText)
  })

  const summaryLabel = createMemo(() => {
    const tools = toolCount()
    const visibleCount = visibleSegments().length
    const stepsText =
      tools > 0
        ? `${tools} tool${tools === 1 ? '' : 's'}`
        : `${visibleCount} ${visibleCount === 1 ? 'step' : 'steps'}`
    if (hasRunning()) return `Working · ${stepsText}…`
    const dur =
      props.durationMs > 0 ? `Worked for ${formatWorkDuration(props.durationMs)}` : 'Worked'
    const failed = failedCount()
    if (failed > 0) return `${dur} · ${stepsText} · ${failed} failed`
    return `${dur} · ${stepsText}`
  })

  return (
    <Show when={visibleSegments().length > 0}>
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
            <span class="turn-worklog-chevron" aria-hidden="true">
              {expanded() ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </span>
            <span class="turn-worklog-label">{summaryLabel()}</span>
          </button>
        </Show>

        <Show when={!foldable() || expanded()}>
          <div class="turn-worklog-body">
            <For each={visibleSegments()}>
              {(segment) => {
                if (segment.kind === 'rail') {
                  return (
                    <ToolCallGroup
                      cards={segment.cards}
                      shouldShimmerTool={props.shouldShimmerTool}
                      onFileClick={props.onFileClick}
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
