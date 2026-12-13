/**
 * Sidebar — the persistent left sessions navigation. Expanded: fixed-width
 * session list with a resize handle. Collapsed (manual or auto): 44px rail.
 */
import { GitBranch, PanelLeftClose, Plus } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import { useSessionActivity } from '../../hooks/useSessionActivity'
import { NOTABLE_ACTIVITY_STATUSES } from '../../lib/ipc'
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
  // Counts every notable attention entry, not just listed ones — the badge
  // summarizes Needs attention, which is workspace-independent. Archived and
  // deleted sessions can't inflate it: lifecycle IPC drops their tracker
  // entries, whose final idle push clears the rows here.
  const attentionCount = createMemo(
    () =>
      new Set(
        activity()
          .filter((entry) => NOTABLE_ACTIVITY_STATUSES.has(entry.status))
          .map((entry) => entry.sessionPath)
      ).size
  )

  return (
    <nav class="app-sidebar" aria-label="Sessions" data-collapsed={props.collapsed || undefined}>
      <Show
        when={!props.collapsed}
        fallback={
          <SidebarRail
            attentionCount={attentionCount()}
            onExpand={props.onToggleCollapsed}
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
                class="sidebar-header-btn sidebar-new-session"
                title={`New session (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
                aria-label="New session"
                onClick={props.onNewSession}
              >
                <Plus size={15} />
              </button>
              <Show when={props.onNewWorktreeSession}>
                {(onNewWorktree) => (
                  <button
                    type="button"
                    class="sidebar-header-btn sidebar-new-worktree"
                    title={`New worktree session (${formatKeyLabel(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys)})`}
                    aria-label="New worktree session"
                    onClick={() => onNewWorktree()()}
                  >
                    <GitBranch size={14} />
                  </button>
                )}
              </Show>
              <NotificationInbox onSelectSession={props.onSelectSession} />
              <button
                type="button"
                class="sidebar-collapse"
                title="Collapse sessions sidebar"
                aria-label="Collapse sessions sidebar"
                onClick={props.onToggleCollapsed}
              >
                <PanelLeftClose size={14} />
              </button>
            </div>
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
