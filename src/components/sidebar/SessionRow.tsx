/**
 * SessionRow — one session in the sidebar list: title, relative time,
 * cost badge (tokens in the tooltip) and an SSH chip for remote workspaces.
 */
import type { SessionListItem } from '../../lib/ipc'
import { formatCurrency, formatRelativeTime } from '../../lib/sessionView'
import { sanitizeSessionTitle } from '../../lib/sessionTitle'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { Show } from 'solid-js'
import { SessionRowMenu } from './SessionRowMenu'

export interface SessionRowProps {
  session: SessionListItem
  active: boolean
  pinned: boolean
  /** Roving tabindex: only the focused row is tabbable. */
  focused: boolean
  ref?: (el: HTMLButtonElement) => void
  onSelect: () => void
  onFocus: () => void
  onKeyDown: (event: KeyboardEvent) => void
  onPin: () => void
  onArchive: () => void
  onRename: () => void
  onDelete: () => void
}

export function SessionRow(props: SessionRowProps) {
  const title = () => sanitizeSessionTitle(props.session.title) ?? 'Untitled session'
  const totalTokens = () =>
    props.session.inputTokens +
    props.session.outputTokens +
    props.session.cacheReadTokens +
    props.session.cacheWriteTokens

  return (
    <div class={`sidebar-session${props.active ? ' is-active' : ''}`}>
      <button
        type="button"
        ref={props.ref}
        class="sidebar-session-open"
        tabindex={props.focused ? '0' : '-1'}
        onClick={props.onSelect}
        onFocus={props.onFocus}
        onKeyDown={props.onKeyDown}
        title={props.session.cwd}
      >
        <span class="sidebar-session-title">{title()}</span>
        <span class="sidebar-session-meta">
          <Show when={isRemoteWorkspaceKey(props.session.workspacePath)}>
            <span class="sidebar-session-ssh">SSH</span>
          </Show>
          <Show when={props.session.cost > 0}>
            <span class="sidebar-session-cost" title={`${totalTokens().toLocaleString()} tokens`}>
              {formatCurrency(props.session.cost)}
            </span>
          </Show>
          <span class="sidebar-session-time">{formatRelativeTime(props.session.updatedAt)}</span>
        </span>
      </button>
      <SessionRowMenu
        pinned={props.pinned}
        title={title()}
        onPin={props.onPin}
        onArchive={props.onArchive}
        onRename={props.onRename}
        onDelete={props.onDelete}
      />
    </div>
  )
}
