/**
 * SidebarRail — the 44px collapsed icon rail shown when the sidebar is
 * auto- or manually collapsed. Expanding lives on the TopBar sidebar toggle
 * (which also carries the Needs attention count), so the rail only offers
 * the create actions.
 */
import { GitBranch, Plus } from '@/lib/icons'
import { Show } from 'solid-js'
import { KEYBINDING_CONFIG } from '../../lib/keybindingConfig'
import { formatKeyLabel } from '../../lib/keybindings'

interface Props {
  onNewSession: () => void
  onNewWorktreeSession?: () => void
}

export function SidebarRail(props: Props) {
  return (
    <div class="sidebar-rail">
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
