import type { Terminal } from '@xterm/xterm'
import { isMacPlatform } from '../../lib/shortcutFormat'
import {
  clearActiveTerminalSelection,
  setActiveTerminalSelection,
} from '../../lib/terminalSelection'

interface AttachTerminalSelectionOptions {
  term: Terminal
  tabId: string
  getCwd: () => string
  getLabel: () => string | undefined
  isVisible: () => boolean
  isDisposed: () => boolean
  onSendSelectionToChat?: (id: string, text: string) => void
}

export interface TerminalSelectionBridge {
  dispose: () => void
  sync: () => void
}

export function attachTerminalSelectionBridge(
  options: AttachTerminalSelectionOptions
): TerminalSelectionBridge {
  const { term, tabId } = options

  const sync = (): void => {
    if (options.isDisposed() || !options.isVisible()) return
    const selected = term.hasSelection() ? term.getSelection() : ''
    if (selected.trim()) {
      setActiveTerminalSelection({
        tabId,
        text: selected,
        cwd: options.getCwd(),
        label: options.getLabel(),
      })
    } else {
      clearActiveTerminalSelection(tabId)
    }
  }

  const onSelectionDisposable = term.onSelectionChange(sync)

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown' || !term.hasSelection()) return true
    const key = event.key.toLowerCase()
    const isSendShortcut = isMacPlatform()
      ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === 'l'
      : !event.metaKey && event.ctrlKey && event.shiftKey && !event.altKey && key === 'l'
    if (!isSendShortcut) return true
    const selected = term.getSelection()
    if (!selected.trim()) return true
    event.preventDefault()
    event.stopPropagation()
    options.onSendSelectionToChat?.(tabId, selected)
    term.clearSelection()
    clearActiveTerminalSelection(tabId)
    return false
  })

  return {
    sync,
    dispose: () => {
      onSelectionDisposable.dispose()
      clearActiveTerminalSelection(tabId)
    },
  }
}
