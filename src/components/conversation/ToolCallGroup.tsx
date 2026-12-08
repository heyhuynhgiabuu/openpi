import { ChevronDown, ChevronRight, Wrench } from '@/lib/icons'
import { type Component, createTrackedEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import { isBackgroundHandoff, isValidPiTaskId, parseTaskDetails } from '../../lib/taskToolHelpers'
import type { ToolCard } from '../../types/session'
import { ToolCardView } from './ToolCardView'

type TaskStatus = 'running' | 'done' | 'error'
type CardRunState = 'running' | 'error' | 'done'

const FOLD_THRESHOLD = 3

function resolveCardState(
  card: ToolCard,
  resolveTaskId?: (card: ToolCard) => string | null,
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
): CardRunState {
  if (card.toolName === 'task') {
    const details = parseTaskDetails(card.args, card.details)
    const candidateId = details.task_id ?? resolveTaskId?.(card) ?? null
    const id = candidateId && isValidPiTaskId(candidateId) ? candidateId : null
    const artifact = id ? (resolveTaskStatus?.(id) ?? null) : null
    if (artifact === 'error') return 'error'
    if (artifact === 'done') return 'done'
    if (artifact === 'running') return 'running'
    if (card.isError) return 'error'
    if (
      card.streaming ||
      (isBackgroundHandoff(details, card.output ?? '', card.streaming) && !details.phase)
    ) {
      return 'running'
    }
    return 'done'
  }
  if (card.streaming) return 'running'
  if (card.isError) return 'error'
  return 'done'
}

export interface ToolCallGroupProps {
  cards: ToolCard[]
  shouldShimmerTool: (card: ToolCard) => boolean
  onFileClick?: (path: string) => void
  onOpenSubSession?: (taskId: string | null) => void
  onCancelTask?: (taskId: string) => Promise<void>
  resolveTaskId?: (card: ToolCard) => string | null
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
  displayPreferences: DisplayPreferences
}

/**
 * Folds >= 3 completed tool calls into a single hairline summary row ("Used N tools")
 * while keeping running or errored runs expanded automatically.
 */
export const ToolCallGroup: Component<ToolCallGroupProps> = (props) => {
  const cardState = (card: ToolCard) =>
    resolveCardState(card, props.resolveTaskId, props.resolveTaskStatus)
  const hasRunning = createMemo(() => props.cards.some((card) => cardState(card) === 'running'))
  const failedCount = createMemo(() => props.cards.filter((c) => cardState(c) === 'error').length)
  const hasError = createMemo(() => failedCount() > 0)
  const foldable = createMemo(() => props.cards.length >= FOLD_THRESHOLD)

  const [userToggled, setUserToggled] = createSignal(false)
  const [expanded, setExpanded] = createSignal(true)

  createTrackedEffect(() => {
    if (userToggled()) return
    if (!foldable()) {
      setExpanded(true)
      return
    }
    setExpanded(hasRunning() || hasError())
  })

  const toggle = () => {
    setUserToggled(true)
    setExpanded((prev) => !prev)
  }

  const label = createMemo(() => {
    const count = props.cards.length
    if (hasRunning()) return `Running ${count} tools…`
    const failed = failedCount()
    if (failed > 0) return `Used ${count} tools · ${failed} failed`
    return `Used ${count} tools`
  })

  return (
    <div class="tool-group-rail">
      <Show when={foldable()}>
        <button
          type="button"
          class={`tool-group-summary${hasError() ? ' has-error' : ''}`}
          aria-expanded={expanded() ? 'true' : 'false'}
          onClick={toggle}
        >
          <span class="tool-group-summary-icon" aria-hidden="true">
            {expanded() ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
          <Wrench size={12} class="tool-group-summary-wrench" aria-hidden="true" />
          <span class="tool-group-summary-label">{label()}</span>
        </button>
      </Show>
      <Show when={!foldable() || expanded()}>
        <div class="tool-group-list">
          <For each={props.cards}>
            {(card) => (
              <ToolCardView
                card={card}
                shimmerActive={props.shouldShimmerTool(card)}
                onFileClick={props.onFileClick}
                onOpenSubSession={props.onOpenSubSession}
                onCancelTask={props.onCancelTask}
                resolveTaskId={props.resolveTaskId}
                resolveTaskStatus={props.resolveTaskStatus}
                displayPreferences={props.displayPreferences}
              />
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
