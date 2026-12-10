import { createSignal } from 'solid-js'
import type { RightPanelTab } from '../components/workbench/RightPanel'

export function useWorkbenchChrome() {
  const [overviewOpen, setOverviewOpen] = createSignal(true)
  const [rightPanelOpen, setRightPanelOpenRaw] = createSignal(false)
  const [rightPanelTab, setRightPanelTab] = createSignal<RightPanelTab>('files')
  const [terminalOpen, setTerminalOpen] = createSignal(false)
  const [newTerminalRequest, setNewTerminalRequest] = createSignal(0)
  let terminalInitialized = false

  const setRightPanelOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(rightPanelOpen()) : next
    if (resolved) setOverviewOpen(false)
    setRightPanelOpenRaw(resolved)
  }

  const openTerminal = () => {
    if (!terminalInitialized) {
      terminalInitialized = true
      setNewTerminalRequest((n) => n + 1)
    }
    setTerminalOpen(true)
  }

  const toggleTerminal = () => {
    if (terminalOpen()) setTerminalOpen(false)
    else openTerminal()
  }

  const toggleOverview = () => {
    const next = !overviewOpen()
    if (next) setRightPanelOpenRaw(false)
    setOverviewOpen(next)
  }
  const toggleRightPanel = () => setRightPanelOpen((prev) => !prev)

  return {
    overviewOpen,
    setOverviewOpen,
    toggleOverview,
    rightPanelOpen,
    setRightPanelOpen,
    toggleRightPanel,
    rightPanelTab,
    setRightPanelTab,
    terminalOpen,
    setTerminalOpen,
    newTerminalRequest,
    setNewTerminalRequest,
    openTerminal,
    toggleTerminal,
  }
}
