/**
 * Sidebar — the persistent left sessions navigation. Expanded: fixed-width
 * session list with a resize handle. Collapsed (manual or auto): 44px rail.
 */
import { GitBranch, Plus, Search } from '@/lib/icons'
import { createSignal, onCleanup, Show } from 'solid-js'
import { useSessionActivity } from '../../hooks/useSessionActivity'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'
import { isMacPlatform } from '../../lib/shortcutFormat'
import { ResizeHandle } from '../ResizeHandle'
import { NotificationInbox } from './NotificationInbox'
import { SessionList, type SessionListProps } from './SessionList'
import { SidebarRail } from './SidebarRail'

export type SidebarProps = Omit<SessionListProps, 'activity'> & {
  width: number
  collapsed: boolean
  onToggleCollapsed: () => void
  onResize: (delta: number) => void
  onResizeEnd: () => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
}

export function Sidebar(props: SidebarProps) {
  const activity = useSessionActivity()
  const [searchOpen, setSearchOpen] = createSignal(false)
  // /resume (openpi:focus-sidebar-search) opens the on-demand search field;
  // the field focuses itself on mount.
  const openSearch = () => setSearchOpen(true)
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
                onClick={() => setSearchOpen((open) => !open)}
              >
                <Search size={14} />
              </button>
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
          <SessionList
            sessions={props.sessions}
            activity={activity()}
            workspaces={props.workspaces}
            activeSessionPath={props.activeSessionPath}
            pinnedSessions={props.pinnedSessions}
            onSelectSession={props.onSelectSession}
            onPinSession={props.onPinSession}
            onArchiveSession={props.onArchiveSession}
            onRenameSession={props.onRenameSession}
            onDeleteSession={props.onDeleteSession}
            searchOpen={searchOpen()}
            onCloseSearch={() => setSearchOpen(false)}
          />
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
