import { ChevronDown, ChevronRight } from '@/lib/icons'
import { type Component, createTrackedEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import {
  isBackgroundHandoff,
  isValidPiTaskId,
  parseTaskDetails,
  taskRunState,
} from '../../lib/taskToolHelpers'
import type { ToolCard } from '../../types/session'
import { isSubagentToolName, ToolCardView } from './ToolCardView'
import { formatToolGroupSummary } from './toolGroupSummary'

type TaskStatus = 'running' | 'done' | 'error'
type CardRunState = 'running' | 'error' | 'done'

const FOLD_THRESHOLD = 2

function resolveCardState(
  card: ToolCard,
  resolveTaskId?: (card: ToolCard) => string | null,
  resolveTaskStatus?: (taskId: string | null) => TaskStatus | null
): CardRunState {
  if (card.toolName === 'task') {
    const details = parseTaskDetails(card.args, card.details)
    const candidateId = details.task_id ?? resolveTaskId?.(card) ?? null
    const id = candidateId && isValidPiTaskId(candidateId) ? candidateId : null
    return taskRunState({
      isError: card.isError,
      streaming: card.streaming,
      artifact: id ? (resolveTaskStatus?.(id) ?? null) : null,
      handoffWithoutPhase:
        isBackgroundHandoff(details, card.output ?? '', card.streaming) && !details.phase,
    })
  }
  if (card.streaming) return 'running'
  if (card.isError) return 'error'
  return 'done'
}

export interface ToolCallGroupProps {
  cards: ToolCard[]
  groupStreaming?: boolean
  hasFinalText?: boolean
  hideSummary?: boolean
  shouldShimmerTool: (card: ToolCard) => boolean
  onFileClick?: (path: string) => void
  onOpenDiff?: (path: string) => void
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
  const hasRunning = createMemo(
    () => Boolean(props.groupStreaming) || props.cards.some((card) => cardState(card) === 'running')
  )
  const failedCount = createMemo(() => props.cards.filter((c) => cardState(c) === 'error').length)
  const hasError = createMemo(() => failedCount() > 0)
  const allSubagents = createMemo(
    () => props.cards.length > 0 && props.cards.every((c) => isSubagentToolName(c.toolName))
  )
  const foldable = createMemo(
    () => !props.hideSummary && !allSubagents() && props.cards.length >= FOLD_THRESHOLD
  )

  const [userToggled, setUserToggled] = createSignal(false)
  const [expanded, setExpanded] = createSignal(true)

  createTrackedEffect(() => {
    if (userToggled()) return
    if (!foldable()) {
      setExpanded(true)
      return
    }
    setExpanded(hasRunning() || hasError() || !props.hasFinalText)
  })

  const toggle = () => {
    setUserToggled(true)
    setExpanded((prev) => !prev)
  }

  const label = createMemo(() =>
    formatToolGroupSummary(props.cards, {
      hasRunning: hasRunning(),
      failedCount: failedCount(),
    })
  )

  return (
    <div class="tool-group-rail">
      <Show when={foldable()}>
        <button
          type="button"
          class={`tool-group-summary${hasError() ? ' has-error' : ''}`}
          aria-expanded={expanded() ? 'true' : 'false'}
          onClick={toggle}
        >
          <span class="tool-group-summary-label">{label()}</span>
          <span class="tool-group-summary-icon" aria-hidden="true">
            <Show when={expanded()} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </span>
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
                onOpenDiff={props.onOpenDiff}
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
