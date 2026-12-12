/**
 * Sidebar — the persistent left sessions navigation. Expanded: fixed-width
 * session list with a resize handle. Collapsed (manual or auto): 44px rail.
 */
import { PanelLeftClose } from '@/lib/icons'
import { Show } from 'solid-js'
import { ResizeHandle } from '../ResizeHandle'
import { SessionList, type SessionListProps } from './SessionList'
import { SidebarRail } from './SidebarRail'

export interface SidebarProps extends SessionListProps {
  width: number
  collapsed: boolean
  onToggleCollapsed: () => void
  onResize: (delta: number) => void
  onResizeEnd: () => void
}

export function Sidebar(props: SidebarProps) {
  return (
    <nav class="app-sidebar" aria-label="Sessions" data-collapsed={props.collapsed || undefined}>
      <Show
        when={!props.collapsed}
        fallback={
          <SidebarRail onExpand={props.onToggleCollapsed} onNewSession={props.onNewSession} />
        }
      >
        <div class="sidebar-panel" style={{ width: `${props.width}px` }}>
          <div class="sidebar-header">
            <span class="sidebar-heading">Sessions</span>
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
          <SessionList
            sessions={props.sessions}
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
