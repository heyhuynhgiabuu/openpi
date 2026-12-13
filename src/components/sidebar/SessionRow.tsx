/**
 * SessionRow — one session in the sidebar list: activity status, title,
 * relative time, cost badge (tokens in the tooltip) and an SSH chip for
 * remote workspaces.
 * The row menu opens from the "…" trigger, Shift+F10 / the ContextMenu key
 * on a focused row, or a right-click — and returns focus here on close.
 */
import type { ActivityStatus, SessionListItem } from '../../lib/ipc'
import { formatCurrency, formatRelativeTime } from '../../lib/sessionView'
import { sanitizeSessionTitle } from '../../lib/sessionTitle'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { Check, Pin, PinOff } from '@/lib/icons'
import { createSignal, Show } from 'solid-js'
import { SessionActivityDot, SessionUnreadDot } from './SessionActivityDot'
import { SessionRowMenu, type SessionRowMenuAnchor } from './SessionRowMenu'

export interface SessionRowProps {
  session: SessionListItem
  active: boolean
  pinned: boolean
  activityStatus?: ActivityStatus
  /** Workspace label shown for cross-workspace attention rows only. */
  workspaceHint?: string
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
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [menuAnchor, setMenuAnchor] = createSignal<SessionRowMenuAnchor | undefined>(undefined)
  let rowRef: HTMLButtonElement | undefined

  const title = () => sanitizeSessionTitle(props.session.title) ?? 'Untitled session'
  const totalTokens = () =>
    props.session.inputTokens +
    props.session.outputTokens +
    props.session.cacheReadTokens +
    props.session.cacheWriteTokens

  const openMenu = (anchor?: SessionRowMenuAnchor) => {
    setMenuAnchor(anchor)
    setMenuOpen(true)
  }

  const onMenuOpenChange = (open: boolean, anchor?: SessionRowMenuAnchor) => {
    setMenuAnchor(anchor)
    setMenuOpen(open)
  }

  const onRowKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
      openMenu()
      return
    }
    props.onKeyDown(event)
  }

  return (
    <div class={`sidebar-session${props.active ? ' is-active' : ''}`}>
      <button
        type="button"
        ref={(el) => {
          rowRef = el
          props.ref?.(el)
        }}
        class="sidebar-session-open"
        tabindex={props.focused ? '0' : '-1'}
        onClick={props.onSelect}
        onFocus={props.onFocus}
        onKeyDown={onRowKeyDown}
        onContextMenu={(event) => {
          event.preventDefault()
          openMenu({ x: event.clientX, y: event.clientY })
        }}
        title={props.session.cwd}
      >
        <SessionActivityDot
          status={props.activityStatus}
          worktreeBranch={props.session.worktreeBranch ?? null}
        />
        <span class="sidebar-session-title">{title()}</span>
        <span class="sidebar-session-meta">
          <Show when={props.workspaceHint}>
            {(hint) => (
              <span class="sidebar-session-workspace" title={`In workspace ${hint()}`}>
                {hint()}
              </span>
            )}
          </Show>
          <Show when={isRemoteWorkspaceKey(props.session.workspacePath)}>
            <span class="sidebar-session-ssh">SSH</span>
          </Show>
          <Show when={props.session.cost > 0}>
            <span class="sidebar-session-cost" title={`${totalTokens().toLocaleString()} tokens`}>
              {formatCurrency(props.session.cost)}
            </span>
          </Show>
          <span class="sidebar-session-time">{formatRelativeTime(props.session.updatedAt)}</span>
          <SessionUnreadDot status={props.activityStatus} />
        </span>
      </button>
      {/* Hover/focus-only actions overlay the meta so they never reserve width. */}
      <div class="sidebar-row-actions" data-open={menuOpen() || undefined}>
        <button
          type="button"
          class="sidebar-row-action"
          tabindex="-1"
          title={props.pinned ? 'Unpin' : 'Pin'}
          aria-label={`${props.pinned ? 'Unpin' : 'Pin'} ${title()}`}
          onClick={(event) => {
            event.stopPropagation()
            props.onPin()
          }}
        >
          <Show when={props.pinned} fallback={<Pin size={13} />}>
            <PinOff size={13} />
          </Show>
        </button>
        <button
          type="button"
          class="sidebar-row-action"
          tabindex="-1"
          title="Mark done (archive)"
          aria-label={`Archive ${title()}`}
          onClick={(event) => {
            event.stopPropagation()
            props.onArchive()
          }}
        >
          <Check size={13} />
        </button>
        <SessionRowMenu
          pinned={props.pinned}
          title={title()}
          open={menuOpen()}
          anchor={menuAnchor()}
          onOpenChange={onMenuOpenChange}
          onRestoreFocus={() => rowRef?.focus()}
          onPin={props.onPin}
          onArchive={props.onArchive}
          onRename={props.onRename}
          onDelete={props.onDelete}
        />
      </div>
    </div>
  )
}
