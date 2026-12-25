import {
  Archive,
  CheckCheck,
  GitBranch,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { useNotifications } from '../../hooks/useNotifications'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import { useExtensionUiStore } from '../../lib/extensionUiStore'
import type { ActivityEntry, SessionListItem } from '../../lib/ipc'
import {
  formatElapsedMs,
  groupMobileInbox,
  type MobileInboxSessionItem,
} from './mobileInboxGrouping'
import { MobileInboxNeedsYou } from './MobileInboxNeedsYou'
import { MobileSheet } from './MobileSheet'

export interface MobileInboxProps {
  appName: string
  sessions: readonly SessionListItem[]
  activity: readonly ActivityEntry[]
  notifications: ReturnType<typeof useNotifications>
  pinnedSessions: ReadonlySet<string>
  activeSessionPath: string | null
  activeStreaming: boolean
  activeReviewChangeCount: number
  onRefresh: () => Promise<void>
  onOpenSession: (path: string) => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onTogglePin: (path: string) => void
  onArchiveSession: (session: SessionListItem) => void
  onDeleteSession: (session: Pick<SessionListItem, 'path' | 'title'>) => void
  onOpenSettings: () => void
}

export function MobileInbox(props: MobileInboxProps) {
  const uiStore = useExtensionUiStore()
  const [refreshing, setRefreshing] = createSignal(false)
  const [newSheetOpen, setNewSheetOpen] = createSignal(false)
  const [actionItem, setActionItem] = createSignal<MobileInboxSessionItem | null>(null)
  const refreshIconClass = createMemo(() => (refreshing() ? 'is-spinning' : ''))
  const actionSheetTitle = createMemo(() => actionItem()?.session.title || 'Session actions')

  const groups = createMemo(() =>
    groupMobileInbox({
      sessions: props.sessions,
      activity: props.activity,
      notifications: props.notifications.items(),
      uiQueue: uiStore.queue(),
      pinnedSessions: props.pinnedSessions,
      activeSessionPath: props.activeSessionPath,
      activeStreaming: props.activeStreaming,
      activeReviewChangeCount: props.activeReviewChangeCount,
    })
  )

  const handleRefresh = async () => {
    if (refreshing()) return
    setRefreshing(true)
    try {
      await props.onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  const renderSessionRow = (item: MobileInboxSessionItem, badge?: string) => (
    <div class={`mobile-inbox-row${item.isActive ? ' is-active' : ''}`}>
      <button
        type="button"
        class="mobile-inbox-row-main"
        onClick={() => props.onOpenSession(item.session.path)}
      >
        <div class="mobile-inbox-row-top">
          <span class="mobile-inbox-row-title">
            <Show when={item.isPinned}>
              <Pin size={12} class="mobile-pin-icon" aria-hidden="true" />
            </Show>
            <span>{item.session.title || 'Untitled session'}</span>
          </span>
          <Show when={badge}>{(text) => <span class="mobile-pill">{text()}</span>}</Show>
        </div>
        <div class="mobile-inbox-row-meta">
          <span>{item.session.workspaceName || item.session.cwd}</span>
          <Show when={item.unreadCount > 0}>
            <span class="mobile-unread-dot">{item.unreadCount} new</span>
          </Show>
          <Show when={item.reviewChangeCount > 0}>
            <span class="mobile-diff-chip-inline">{item.reviewChangeCount} files</span>
          </Show>
        </div>
      </button>
      <button
        type="button"
        class="mobile-icon-btn"
        aria-label={`Actions for ${item.session.title || 'session'}`}
        onClick={() => setActionItem(item)}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
    </div>
  )

  return (
    <div class="mobile-surface mobile-inbox" data-mobile-surface="inbox">
      <header class="mobile-header">
        <div class="mobile-header-title-wrap">
          <h1 class="mobile-header-title">{props.appName}</h1>
        </div>
        <div class="mobile-header-actions">
          <button
            type="button"
            class="mobile-icon-btn"
            aria-label="Refresh sessions"
            disabled={refreshing()}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={18} class={refreshIconClass()} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="mobile-icon-btn"
            aria-label="New session"
            onClick={() =>
              props.onNewWorktreeSession && runtimeCapabilities().canCreateWorktree
                ? setNewSheetOpen(true)
                : props.onNewSession()
            }
          >
            <Plus size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            class="mobile-icon-btn"
            aria-label="Mobile settings"
            onClick={props.onOpenSettings}
          >
            <Settings size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div class="mobile-scroll-body">
        <MobileInboxNeedsYou
          confirmGates={groups().needsYouConfirmGates}
          questions={groups().needsYouQuestions}
          onRespondConfirm={(id, confirmed, rememberScope) =>
            uiStore.respondById(id, rememberScope ? { confirmed, rememberScope } : { confirmed })
          }
          onOpenSession={props.onOpenSession}
        />

        <Show when={groups().running.length > 0}>
          <section class="mobile-inbox-section" aria-label="Running">
            <h2 class="mobile-section-heading">Running</h2>
            <For each={groups().running}>
              {(item) =>
                renderSessionRow(
                  item,
                  item.activity ? formatElapsedMs(item.activity.since) : 'Live'
                )
              }
            </For>
          </section>
        </Show>

        <Show when={groups().readyToReview.length > 0}>
          <section class="mobile-inbox-section" aria-label="Ready to Review">
            <h2 class="mobile-section-heading">Ready to Review</h2>
            <For each={groups().readyToReview}>
              {(item) =>
                renderSessionRow(item, item.activity?.status === 'error' ? 'Error' : undefined)
              }
            </For>
          </section>
        </Show>

        <section class="mobile-inbox-section" aria-label="Recent">
          <h2 class="mobile-section-heading">Recent</h2>
          <Show
            when={groups().recent.length > 0 || props.sessions.length > 0}
            fallback={<p class="mobile-empty-note">No sessions yet. Tap + to start one.</p>}
          >
            <For each={groups().recent}>{(item) => renderSessionRow(item)}</For>
          </Show>
        </section>
      </div>

      <MobileSheet open={newSheetOpen()} title="New Session" onClose={() => setNewSheetOpen(false)}>
        <div class="mobile-sheet-actions">
          <button
            type="button"
            class="mobile-sheet-action"
            onClick={() => {
              setNewSheetOpen(false)
              props.onNewSession()
            }}
          >
            <Plus size={16} aria-hidden="true" />
            <span>New session</span>
          </button>
          <Show when={props.onNewWorktreeSession}>
            {(createWorktree) => (
              <button
                type="button"
                class="mobile-sheet-action"
                onClick={() => {
                  setNewSheetOpen(false)
                  createWorktree()()
                }}
              >
                <GitBranch size={16} aria-hidden="true" />
                <span>New worktree session</span>
              </button>
            )}
          </Show>
        </div>
      </MobileSheet>

      <MobileSheet
        open={actionItem() !== null}
        title={actionSheetTitle()}
        onClose={() => setActionItem(null)}
      >
        <Show when={actionItem()}>
          {(getItem) => (
            <div class="mobile-sheet-actions">
              <button
                type="button"
                class="mobile-sheet-action"
                onClick={() => {
                  props.onTogglePin(getItem().session.path)
                  setActionItem(null)
                }}
              >
                {getItem().isPinned ? (
                  <PinOff size={16} aria-hidden="true" />
                ) : (
                  <Pin size={16} aria-hidden="true" />
                )}
                <span>{getItem().isPinned ? 'Unpin' : 'Pin'}</span>
              </button>
              <Show when={getItem().unreadNotificationIds.length > 0}>
                <button
                  type="button"
                  class="mobile-sheet-action"
                  onClick={() => {
                    void props.notifications.markRead(getItem().unreadNotificationIds)
                    setActionItem(null)
                  }}
                >
                  <CheckCheck size={16} aria-hidden="true" />
                  <span>Mark read</span>
                </button>
              </Show>
              <button
                type="button"
                class="mobile-sheet-action"
                onClick={() => {
                  props.onArchiveSession(getItem().session)
                  setActionItem(null)
                }}
              >
                <Archive size={16} aria-hidden="true" />
                <span>Archive</span>
              </button>
              <button
                type="button"
                class="mobile-sheet-action is-danger"
                onClick={() => {
                  const target = getItem().session
                  setActionItem(null)
                  props.onDeleteSession({ path: target.path, title: target.title })
                }}
              >
                <Trash2 size={16} aria-hidden="true" />
                <span>Delete</span>
              </button>
            </div>
          )}
        </Show>
      </MobileSheet>
    </div>
  )
}
