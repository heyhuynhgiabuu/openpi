import { MessageSquare } from '@/lib/icons'
import { Show } from 'solid-js'
import { isMacPlatform } from '../../lib/shortcutFormat'
import { activeTerminalSelection } from '../../lib/terminalSelection'

interface TerminalSelectionActionProps {
  activeTabId: string
  onAddSelection: (text: string) => void
}

export function TerminalSelectionAction(props: TerminalSelectionActionProps) {
  const current = () => {
    const sel = activeTerminalSelection()
    return sel && sel.tabId === props.activeTabId ? sel : null
  }
  const shortcut = () => (isMacPlatform() ? '⌘L' : 'Ctrl+Shift+L')

  return (
    <Show when={current()}>
      {(sel) => (
        <button
          type="button"
          class="terminal-selection-add-btn"
          title={`Add selected terminal output to chat (${shortcut()})`}
          onMouseDown={(e) => {
            // Keep xterm focus/selection intact until click completes.
            e.preventDefault()
          }}
          onClick={() => props.onAddSelection(sel().text)}
        >
          <MessageSquare size={12} />
          <span>Add to chat</span>
          <span class="terminal-selection-kbd">{shortcut()}</span>
        </button>
      )}
    </Show>
  )
}
