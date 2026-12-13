/**
 * SessionActivityDot — accessible per-session activity indicator. Running and
 * compacting use a spinner; attention states use a colored dot plus
 * screen-reader text so status is never carried by color alone. The fixed-width slot
 * keeps row titles aligned when a session is idle.
 */
import { Show } from 'solid-js'
import type { ActivityStatus } from '../../lib/ipc'

type VisibleActivityStatus = Exclude<ActivityStatus, 'idle'>

const STATUS_LABELS: Readonly<Record<VisibleActivityStatus, string>> = {
  needs_input: 'Agent needs input',
  error: 'Agent error',
  running: 'Agent is running',
  compacting: 'Agent is compacting',
  unreviewed: 'Agent output is unreviewed',
}

function isSpinner(status: VisibleActivityStatus): boolean {
  return status === 'running' || status === 'compacting'
}

export function SessionActivityDot(props: { status?: ActivityStatus }) {
  const visibleStatus = (): VisibleActivityStatus | null => {
    const status = props.status
    return status && status !== 'idle' ? status : null
  }

  return (
    <span class="sidebar-activity-slot">
      <Show when={visibleStatus()}>
        {(status) => (
          <span
            class={`sidebar-activity sidebar-activity-${status()}`}
            title={STATUS_LABELS[status()]}
          >
            <span class="sidebar-sr-only">{STATUS_LABELS[status()]}</span>
            <Show
              when={isSpinner(status())}
              fallback={
                <span
                  class={`sidebar-activity-dot sidebar-activity-dot-${status()}`}
                  aria-hidden="true"
                />
              }
            >
              <span class="sidebar-activity-spinner" aria-hidden="true" />
            </Show>
          </span>
        )}
      </Show>
    </span>
  )
}
