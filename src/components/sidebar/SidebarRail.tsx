/**
 * SidebarRail — the 44px collapsed icon rail shown when the sidebar is
 * auto- or manually collapsed. The Sessions icon expands the panel and carries
 * the Needs attention count.
 */
import { GitBranch, PanelLeft, Plus } from '@/lib/icons'
import { Show } from 'solid-js'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'

interface Props {
  attentionCount: number
  onExpand: () => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
}

export function SidebarRail(props: Props) {
  const label = () =>
    props.attentionCount > 0
      ? `Expand sessions sidebar, ${props.attentionCount} need attention`
      : 'Expand sessions sidebar'

  return (
    <div class="sidebar-rail">
      <button
        type="button"
        class="sidebar-rail-button"
        title="Expand sessions sidebar"
        aria-label={label()}
        onClick={props.onExpand}
      >
        <PanelLeft size={16} />
        <Show when={props.attentionCount > 0}>
          <span class="sidebar-rail-badge" aria-hidden="true">
            {props.attentionCount > 99 ? '99+' : props.attentionCount}
          </span>
        </Show>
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
      <Show when={props.onNewWorktreeSession}>
        {(onNewWorktree) => (
          <button
            type="button"
            class="sidebar-rail-button"
            title={`New worktree session (${formatKeyLabel(KEYBINDING_CONFIG.newWorktreeSession.defaultKeys)})`}
            aria-label="New worktree session"
            onClick={() => onNewWorktree()()}
          >
            <GitBranch size={15} />
          </button>
        )}
      </Show>
    </div>
  )
}
