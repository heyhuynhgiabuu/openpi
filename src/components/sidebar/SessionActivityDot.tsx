/**
 * SessionActivityDot — the leading status icon of a sidebar row, Devin-style:
 * idle = small muted dot, worktree idle = branch icon, running/compacting =
 * spinner, needs input = alert circle, error = warning triangle. Unreviewed
 * output is a trailing blue dot (SessionUnreadDot) so the leading icon keeps
 * describing the session's state. Every non-idle state carries screen-reader
 * text so status is never conveyed by color or shape alone.
 */
import { AlertTriangle, CircleAlert, GitBranch } from '@/lib/icons'
import { Match, Show, Switch } from 'solid-js'
import type { ActivityStatus } from '../../lib/ipc'

type VisibleActivityStatus = Exclude<ActivityStatus, 'idle'>

const STATUS_LABELS: Readonly<Record<VisibleActivityStatus, string>> = {
  needs_input: 'Agent needs input',
  error: 'Agent error',
  running: 'Agent is running',
  compacting: 'Agent is compacting',
  unreviewed: 'Agent output is unreviewed',
}

export function SessionActivityDot(props: {
  status?: ActivityStatus
  /** Set for sessions in an isolated git worktree (Devin's PR/branch icon analog). */
  worktreeBranch?: string | null
}) {
  const status = () => props.status ?? 'idle'
  const leadingLabel = (): string | null => {
    const current = status()
    return current === 'idle' || current === 'unreviewed' ? null : STATUS_LABELS[current]
  }

  return (
    <span class="sidebar-activity-slot" title={leadingLabel() ?? undefined}>
      <Show when={leadingLabel()}>{(label) => <span class="sidebar-sr-only">{label()}</span>}</Show>
      <Switch
        fallback={
          <Show
            when={props.worktreeBranch}
            fallback={<span class="sidebar-activity-idle" aria-hidden="true" />}
          >
            <span class="sidebar-activity-worktree" title={`Worktree: ${props.worktreeBranch}`}>
              <span class="sidebar-sr-only">Worktree session</span>
              <GitBranch size={12} aria-hidden="true" />
            </span>
          </Show>
        }
      >
        <Match when={status() === 'running' || status() === 'compacting'}>
          <span class="sidebar-activity-spinner" aria-hidden="true" />
        </Match>
        <Match when={status() === 'needs_input'}>
          <CircleAlert size={13} class="sidebar-activity-needs-input" aria-hidden="true" />
        </Match>
        <Match when={status() === 'error'}>
          <AlertTriangle size={13} class="sidebar-activity-error" aria-hidden="true" />
        </Match>
      </Switch>
    </span>
  )
}

/** Trailing unread marker for unreviewed output (Devin's blue dot). */
export function SessionUnreadDot(props: { status?: ActivityStatus }) {
  return (
    <Show when={props.status === 'unreviewed'}>
      <span class="sidebar-activity-unread" title={STATUS_LABELS.unreviewed}>
        <span class="sidebar-sr-only">{STATUS_LABELS.unreviewed}</span>
      </span>
    </Show>
  )
}
