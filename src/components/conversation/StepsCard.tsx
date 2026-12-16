import { CheckCircle2, Circle, CircleAlert, CircleDashed, CircleDot, Loader2 } from '@/lib/icons'
import { type Component, For, Match, Show, Switch } from 'solid-js'
import type { ChecklistSnapshot, ChecklistStepStatus } from './checklistSteps'

const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function stepStatusLabel(status: ChecklistStepStatus): string {
  switch (status) {
    case 'done':
      return 'Done'
    case 'in_progress':
      return 'In progress'
    case 'failed':
      return 'Failed'
    case 'skipped':
      return 'Skipped'
    case 'pending':
      return 'Pending'
    default: {
      const exhaustive: never = status
      return exhaustive
    }
  }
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

export interface StepsProgressTriggerProps {
  snapshot: ChecklistSnapshot
  expanded: boolean
  onToggle: () => void
}

/**
 * Inline `◔ 4/5 steps` trigger matching Antigravity's header row next to `Worked for Xs >`.
 */
export const StepsProgressTrigger: Component<StepsProgressTriggerProps> = (props) => {
  const dashOffset = () => {
    const ratio =
      props.snapshot.totalCount > 0
        ? Math.min(1, Math.max(0, props.snapshot.doneCount / props.snapshot.totalCount))
        : 0
    return RING_CIRCUMFERENCE * (1 - ratio)
  }

  return (
    <button
      type="button"
      class={`steps-trigger${props.snapshot.hasFailed ? ' has-error' : ''}`}
      aria-expanded={props.expanded ? 'true' : 'false'}
      onClick={() => props.onToggle()}
    >
      <svg
        class="steps-progress-ring"
        width="13"
        height="13"
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          stroke-opacity="0.28"
          stroke-width="1.75"
        />
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-dasharray={`${RING_CIRCUMFERENCE}`}
          stroke-dashoffset={`${dashOffset()}`}
          stroke-linecap="round"
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span class="steps-trigger-count">
        {props.snapshot.doneCount}/{props.snapshot.totalCount} steps
      </span>
    </button>
  )
}

export interface StepsListCardProps {
  snapshot: ChecklistSnapshot
  agentStreaming: boolean
}

/**
 * Clean border-only rounded checklist box rendered directly below the `Worked for Xs > ◔ N/M steps`
 * header row when expanded.
 */
export const StepsListCard: Component<StepsListCardProps> = (props) => {
  return (
    <section class="steps-card" aria-label="Task steps">
      <Show when={props.snapshot.explanation}>
        {(note) => <div class="steps-card-explanation">{note()}</div>}
      </Show>
      <ul class="steps-card-list">
        <For each={props.snapshot.items}>
          {(item) => (
            <li class={`steps-card-item is-${item.status}`}>
              <StepStatusIcon status={item.status} agentStreaming={props.agentStreaming} />
              <span class="sr-only">{stepStatusLabel(item.status)}: </span>
              <span class="steps-card-title">{item.title}</span>
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}
