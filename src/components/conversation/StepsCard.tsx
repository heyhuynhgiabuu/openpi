import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleDashed,
  CircleDot,
  Loader2,
} from '@/lib/icons'
import {
  type Component,
  createSignal,
  createTrackedEffect,
  For,
  Match,
  Show,
  Switch,
} from 'solid-js'
import type { ChecklistSnapshot, ChecklistStepStatus } from './checklistSteps'

export interface StepsCardProps {
  snapshot: ChecklistSnapshot
  agentStreaming: boolean
}

function StepStatusIcon(props: { status: ChecklistStepStatus; agentStreaming: boolean }) {
  return (
    <Switch>
      <Match when={props.status === 'done'}>
        <CheckCircle2 size={13} class="steps-card-icon is-done" aria-hidden="true" />
      </Match>
      <Match when={props.status === 'in_progress'}>
        <Show
          when={props.agentStreaming}
          fallback={<CircleDot size={13} class="steps-card-icon is-active" aria-hidden="true" />}
        >
          <Loader2 size={13} class="steps-card-icon is-active spin" aria-hidden="true" />
        </Show>
      </Match>
      <Match when={props.status === 'failed'}>
        <CircleAlert size={13} class="steps-card-icon is-failed" aria-hidden="true" />
      </Match>
      <Match when={props.status === 'skipped'}>
        <CircleDashed size={13} class="steps-card-icon is-skipped" aria-hidden="true" />
      </Match>
      <Match when={props.status === 'pending'}>
        <Circle size={13} class="steps-card-icon is-pending" aria-hidden="true" />
      </Match>
    </Switch>
  )
}

/**
 * Pure-renderer checklist card coalescing `update_plan`, `update_steps`, `todowrite`,
 * and `todo_write` tool calls within a turn into one live-updating card.
 */
export const StepsCard: Component<StepsCardProps> = (props) => {
  const shouldAutoExpand = () =>
    props.agentStreaming ||
    props.snapshot.hasInProgress ||
    props.snapshot.hasFailed ||
    !props.snapshot.allDone

  const [userToggled, setUserToggled] = createSignal(false)
  const [expanded, setExpanded] = createSignal(true)

  createTrackedEffect(() => {
    if (userToggled()) return
    setExpanded(shouldAutoExpand())
  })

  const toggle = () => {
    setUserToggled(true)
    setExpanded((prev) => !prev)
  }

  return (
    <section class="steps-card" aria-label="Task steps">
      <button
        type="button"
        class={`steps-card-header${props.snapshot.hasFailed ? ' has-error' : ''}`}
        aria-expanded={expanded() ? 'true' : 'false'}
        onClick={toggle}
      >
        <span class="steps-card-count">
          {props.snapshot.doneCount}/{props.snapshot.totalCount} steps
        </span>
        <Show when={props.snapshot.explanation}>
          {(note) => <span class="steps-card-explanation">{note()}</span>}
        </Show>
        <span class="steps-card-chevron" aria-hidden="true">
          <Show when={expanded()} fallback={<ChevronRight size={13} />}>
            <ChevronDown size={13} />
          </Show>
        </span>
      </button>

      <Show when={expanded()}>
        <ul class="steps-card-list">
          <For each={props.snapshot.items}>
            {(item) => (
              <li class={`steps-card-item is-${item.status}`}>
                <StepStatusIcon status={item.status} agentStreaming={props.agentStreaming} />
                <span class="steps-card-title">{item.title}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  )
}
