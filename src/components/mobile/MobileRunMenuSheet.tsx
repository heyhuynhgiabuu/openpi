import { Archive, GitBranch, Monitor, Pin, PinOff, Plus, Settings } from '@/lib/icons'
import { Show } from 'solid-js'
import { MobileSheet } from './MobileSheet'

export interface MobileRunMenuSheetProps {
  open: boolean
  isPinned: boolean
  onClose: () => void
  onOpenPreview: () => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onTogglePin: () => void
  onArchive: () => void
  onOpenSettings: () => void
}

export function MobileRunMenuSheet(props: MobileRunMenuSheetProps) {
  const runThenClose = (fn: () => void) => () => {
    props.onClose()
    fn()
  }

  return (
    <MobileSheet open={props.open} title="Session Actions" onClose={props.onClose}>
      <div class="mobile-sheet-actions">
        <button
          type="button"
          class="mobile-sheet-action"
          onClick={runThenClose(props.onOpenPreview)}
        >
          <Monitor size={16} aria-hidden="true" />
          <span>Preview & Logs</span>
        </button>
        <button
          type="button"
          class="mobile-sheet-action"
          onClick={runThenClose(props.onNewSession)}
        >
          <Plus size={16} aria-hidden="true" />
          <span>New session</span>
        </button>
        <Show when={props.onNewWorktreeSession}>
          {(createWorktree) => (
            <button
              type="button"
              class="mobile-sheet-action"
              onClick={runThenClose(() => createWorktree()())}
            >
              <GitBranch size={16} aria-hidden="true" />
              <span>New worktree session</span>
            </button>
          )}
        </Show>
        <button type="button" class="mobile-sheet-action" onClick={runThenClose(props.onTogglePin)}>
          {props.isPinned ? (
            <PinOff size={16} aria-hidden="true" />
          ) : (
            <Pin size={16} aria-hidden="true" />
          )}
          <span>{props.isPinned ? 'Unpin session' : 'Pin session'}</span>
        </button>
        <button type="button" class="mobile-sheet-action" onClick={runThenClose(props.onArchive)}>
          <Archive size={16} aria-hidden="true" />
          <span>Archive session</span>
        </button>
        <button
          type="button"
          class="mobile-sheet-action"
          onClick={runThenClose(props.onOpenSettings)}
        >
          <Settings size={16} aria-hidden="true" />
          <span>Settings</span>
        </button>
      </div>
    </MobileSheet>
  )
}
