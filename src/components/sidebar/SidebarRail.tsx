/**
 * SidebarRail — the 44px collapsed icon rail shown when the sidebar is
 * auto- or manually collapsed. Sessions icon expands the panel.
 */
import { PanelLeft, Plus } from '@/lib/icons'

interface Props {
  onExpand: () => void
  onNewSession: () => void
}

export function SidebarRail(props: Props) {
  return (
    <div class="sidebar-rail">
      <button
        type="button"
        class="sidebar-rail-button"
        title="Expand sessions sidebar"
        aria-label="Expand sessions sidebar"
        onClick={props.onExpand}
      >
        <PanelLeft size={16} />
      </button>
      <button
        type="button"
        class="sidebar-rail-button"
        title="New session"
        aria-label="New session"
        onClick={props.onNewSession}
      >
        <Plus size={16} />
      </button>
    </div>
  )
}
