/**
 * Sidebar — the persistent left sessions navigation. Expanded: fixed-width
 * session list with a resize handle. Collapsed (manual or auto): 44px rail.
 */
import { PanelLeftClose } from '@/lib/icons'
import { createMemo, Show } from 'solid-js'
import { useSessionActivity } from '../../hooks/useSessionActivity'
import { NOTABLE_ACTIVITY_STATUSES } from '../../lib/ipc'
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
          />
        }
      >
        <div class="sidebar-panel" style={{ width: `${props.width}px` }}>
          <div class="sidebar-header">
            <span class="sidebar-heading">Sessions</span>
            <div class="sidebar-header-actions">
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
            onNewSession={props.onNewSession}
            onNewWorktreeSession={props.onNewWorktreeSession}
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
