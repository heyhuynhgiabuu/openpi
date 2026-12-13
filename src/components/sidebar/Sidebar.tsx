/**
 * Sidebar — the persistent left sessions navigation. Expanded: fixed-width
 * session list with a resize handle. Collapsed (manual or auto): 44px rail.
 * The header hosts Search / View / Inbox; the View menu's group+sort modes
 * and the sessions↔archived view are owned here.
 */
import { GitBranch, Plus, Search } from '@/lib/icons'
import { createSignal, onCleanup, onSettled, Show } from 'solid-js'
import { useSessionActivity } from '../../hooks/useSessionActivity'
import type { useAppArchive } from '../../hooks/useAppArchive'
import { useNotifications } from '../../hooks/useNotifications'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'
import { isMacPlatform } from '../../lib/shortcutFormat'
import type { SidebarSortMode } from '../../lib/sidebarSections'
import type { GroupMode } from '../../types/session'
import { ResizeHandle } from '../ResizeHandle'
import { ArchivedList } from './ArchivedList'
import { NotificationInbox } from './NotificationInbox'
import { SessionList, type SessionListProps } from './SessionList'
import { SidebarRail } from './SidebarRail'
import { ViewMenu } from './ViewMenu'

const GROUP_BY_PREF = 'sidebar.group_by'
const SORT_BY_PREF = 'sidebar.sort_by'

export type SidebarProps = Omit<
  SessionListProps,
  'activity' | 'groupBy' | 'sortBy' | 'onMarkAllDone'
> & {
  width: number
  collapsed: boolean
  onToggleCollapsed: () => void
  onResize: (delta: number) => void
  onResizeEnd: () => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  /** Archived-mode rows + restore/delete come through the archive hook. */
  archive: Pick<
    ReturnType<typeof useAppArchive>,
    | 'archivedSessions'
    | 'loadArchivedSessions'
    | 'handleUnarchiveSession'
    | 'handleDeleteArchivedSession'
  >
}

export function Sidebar(props: SidebarProps) {
  const activity = useSessionActivity()
  const notifications = useNotifications()
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [groupBy, setGroupBySignal] = createSignal<GroupMode>('workspace')
  const [sortBy, setSortBySignal] = createSignal<SidebarSortMode>('updated')
  const [view, setView] = createSignal<'sessions' | 'archived'>('sessions')

  const setGroupBy = (mode: GroupMode) => {
    setGroupBySignal(mode)
    void window.openpi.setPref(GROUP_BY_PREF, mode)
  }
  const setSortBy = (mode: SidebarSortMode) => {
    setSortBySignal(mode)
    void window.openpi.setPref(SORT_BY_PREF, mode)
  }

  const showArchived = () => {
    setView('archived')
    void props.archive.loadArchivedSessions()
  }
  const markAllDone = () => {
    void window.openpi.markAllActivityViewed().catch(() => undefined)
    void notifications.markAllRead().catch(() => undefined)
  }

  onSettled(() => {
    void window.openpi
      .getPref(GROUP_BY_PREF)
      .then((value) => {
        if (value === 'workspace' || value === 'time') setGroupBySignal(value)
      })
      .catch(() => {})
    void window.openpi
      .getPref(SORT_BY_PREF)
      .then((value) => {
        if (value === 'updated' || value === 'created') setSortBySignal(value)
      })
      .catch(() => {})
  })
  // /resume (openpi:focus-sidebar-search) opens the on-demand search field;
  // the field focuses itself on mount.
  const openSearch = () => {
    setView('sessions')
    setSearchOpen(true)
  }
  document.addEventListener('openpi:focus-sidebar-search', openSearch)
  onCleanup(() => document.removeEventListener('openpi:focus-sidebar-search', openSearch))

  return (
    <nav class="app-sidebar" aria-label="Sessions" data-collapsed={props.collapsed || undefined}>
      <Show
        when={!props.collapsed}
        fallback={
          <SidebarRail
            onNewSession={props.onNewSession}
            onNewWorktreeSession={props.onNewWorktreeSession}
          />
        }
      >
        <div class="sidebar-panel" style={{ width: `${props.width}px` }}>
          <div class="sidebar-header">
            <span class="sidebar-heading">Sessions</span>
            <div class="sidebar-header-actions">
              <button
                type="button"
                class="sidebar-header-btn"
                title="Search sessions"
                aria-label="Toggle session search"
                aria-pressed={searchOpen() ? 'true' : 'false'}
                onClick={() => (searchOpen() ? setSearchOpen(false) : openSearch())}
              >
                <Search size={14} />
              </button>
              <ViewMenu
                groupBy={groupBy()}
                sortBy={sortBy()}
                onGroupBy={setGroupBy}
                onSortBy={setSortBy}
                onShowArchived={showArchived}
              />
              <NotificationInbox onSelectSession={props.onSelectSession} />
            </div>
          </div>
          <div class="sidebar-new-row">
            <button
              type="button"
              class="sidebar-new-session"
              title={`New session (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
              aria-label="New session"
              onClick={props.onNewSession}
            >
              <Plus size={14} />
              <span>New session</span>
            </button>
            <Show when={props.onNewWorktreeSession}>
              {(onNewWorktree) => (
                <button
                  type="button"
                  class="sidebar-row-action sidebar-new-worktree"
                  title={`New worktree session (${formatKeyLabel(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys)})`}
                  aria-label="New worktree session"
                  onClick={() => onNewWorktree()()}
                >
                  <GitBranch size={13} />
                </button>
              )}
            </Show>
          </div>
          <Show
            when={view() === 'sessions'}
            fallback={
              <ArchivedList
                items={props.archive.archivedSessions()}
                onBack={() => setView('sessions')}
                onRestore={(path) => void props.archive.handleUnarchiveSession(path)}
                onDelete={(path) => void props.archive.handleDeleteArchivedSession(path)}
              />
            }
          >
            <SessionList
              sessions={props.sessions}
              activity={activity()}
              workspaces={props.workspaces}
              activeSessionPath={props.activeSessionPath}
              pinnedSessions={props.pinnedSessions}
              groupBy={groupBy()}
              sortBy={sortBy()}
              onSelectSession={props.onSelectSession}
              onPinSession={props.onPinSession}
              onArchiveSession={props.onArchiveSession}
              onRenameSession={props.onRenameSession}
              onDeleteSession={props.onDeleteSession}
              onMarkAllDone={markAllDone}
              searchOpen={searchOpen()}
              onCloseSearch={() => setSearchOpen(false)}
            />
          </Show>
        </div>
        <ResizeHandle
          direction="horizontal"
          onResize={props.onResize}
          onResizeEnd={props.onResizeEnd}
          class="sidebar-resize"
        />
      </Show>
    </nav>
  )
}
