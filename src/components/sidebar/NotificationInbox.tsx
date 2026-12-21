/**
 * NotificationInbox — persisted background-session inbox in the sessions
 * sidebar. The panel is deliberately render-only; sqlite state and liveness
 * decisions stay in Electron main / the existing session-open path.
 */
import { createMemo, createSignal, For, Show } from 'solid-js'
import { useNotifications } from '../../hooks/useNotifications'
import type { NotificationItem, NotificationKind } from '../../lib/ipc'
import { Inbox } from '../../lib/icons'
import { formatRelativeTime } from '../../lib/sessionView'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

type NotificationFilter = 'all' | 'unread'

function kindLabel(kind: NotificationKind): string {
  switch (kind) {
    case 'finished':
      return 'Finished'
    case 'needs_input':
      return 'Needs input'
    case 'error':
      return 'Error'
    case 'aborted':
      return 'Aborted'
    default: {
      const exhaustive: never = kind
      return exhaustive
    }
  }
}

function rowText(item: NotificationItem): string {
  return item.kind === 'finished' ? item.snippet : (item.reason ?? item.snippet)
}

export interface NotificationPanelProps {
  items: NotificationItem[]
  unreadCount: number
  onOpen: (item: NotificationItem) => void
  onMarkAllRead: () => void
}

/** Pure panel body, exported so interaction tests do not depend on the app-wide singleton. */
export function NotificationPanel(props: NotificationPanelProps) {
  const [filter, setFilter] = createSignal<NotificationFilter>('all')
  const visibleItems = createMemo(() =>
    filter() === 'unread' ? props.items.filter((item) => item.readAt === null) : props.items
  )
  const emptyText = createMemo(() =>
    filter() === 'unread'
      ? 'No unread notifications.'
      : 'No notifications yet. Background session updates will appear here.'
  )

  return (
    <div class="notification-panel">
      <div class="notification-header">
        <span class="notification-title">Notifications</span>
        <button
          type="button"
          class="notification-mark-all"
          disabled={props.unreadCount === 0}
          onClick={() => props.onMarkAllRead()}
        >
          Mark all read
        </button>
      </div>
      <div class="notification-tabs">
        <button
          type="button"
          aria-pressed={filter() === 'all' ? 'true' : 'false'}
          class="notification-tab"
          data-active={filter() === 'all' || undefined}
          onClick={() => setFilter('all')}
        >
          All
        </button>
        <button
          type="button"
          aria-pressed={filter() === 'unread' ? 'true' : 'false'}
          class="notification-tab"
          data-active={filter() === 'unread' || undefined}
          onClick={() => setFilter('unread')}
        >
          Unread{props.unreadCount > 0 ? ` (${props.unreadCount})` : ''}
        </button>
      </div>
      <div class="notification-list">
        <Show
          when={visibleItems().length > 0}
          fallback={<output class="notification-empty">{emptyText()}</output>}
        >
          <For each={visibleItems()}>
            {(item) => (
              <button
                type="button"
                class="notification-row"
                data-kind={item.kind}
                data-unread={item.readAt === null || undefined}
                onClick={() => props.onOpen(item)}
              >
                <span class="notification-kind-dot" aria-hidden="true" />
                <span class="notification-row-main">
                  <span class="notification-row-top">
                    <span class="notification-row-title">{item.title}</span>
                    <time class="notification-time" datetime={item.createdAt}>
                      {formatRelativeTime(item.createdAt)}
                    </time>
                  </span>
                  <span class="notification-kind-label">{kindLabel(item.kind)}</span>
                  <span class="notification-snippet">{rowText(item)}</span>
                </span>
              </button>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}

export interface NotificationInboxProps {
  onSelectSession: (path: string) => void
  triggerClass?: string
  badgeClass?: string
  iconSize?: number
  label?: string
  placement?: 'bottom-start' | 'right-start' | 'top' | 'top-start'
}

export function NotificationInbox(props: NotificationInboxProps) {
  const notifications = useNotifications()
  const [open, setOpen] = createSignal(false)
  const label = () => props.label ?? 'Inbox'
  const triggerLabel = createMemo(() =>
    notifications.unreadCount() > 0 ? `${label()}, ${notifications.unreadCount()} unread` : label()
  )

  const openItem = (item: NotificationItem): void => {
    // Dedupe means one row owns the latest state for a session. Opening it is
    // an explicit acknowledgment even if session loading later fails, so mark
    // it read first and delegate liveness to the existing open-session path.
    void notifications.markRead([item.id]).catch(() => undefined)
    props.onSelectSession(item.sessionPath)
    setOpen(false)
  }

  return (
    <Popover
      open={open()}
      onOpenChange={(next) => setOpen(next)}
      placement={props.placement ?? 'right-start'}
      gutter={8}
    >
      <PopoverTrigger
        class={props.triggerClass ?? 'app-rail-btn'}
        title={label()}
        aria-label={triggerLabel()}
      >
        <Inbox size={props.iconSize ?? 16} aria-hidden="true" />
        <Show when={notifications.unreadCount() > 0}>
          <span
            class={props.badgeClass ?? 'app-rail-badge app-rail-badge--unread'}
            aria-hidden="true"
          >
            {notifications.unreadCount() > 99 ? '99+' : notifications.unreadCount()}
          </span>
        </Show>
      </PopoverTrigger>
      <PopoverContent class="notification-popover">
        <NotificationPanel
          items={notifications.items()}
          unreadCount={notifications.unreadCount()}
          onOpen={openItem}
          onMarkAllRead={() => void notifications.markAllRead().catch(() => undefined)}
        />
      </PopoverContent>
    </Popover>
  )
}
