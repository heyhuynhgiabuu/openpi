import { createSignal } from 'solid-js'
import { isDiffPreviewTab } from '../lib/previewTabs'

export function createSidePanelToggles(
  chrome: ReturnType<typeof useWorkbenchChrome>,
  tabs: {
    openFiles: () => string[]
    activeFileIdx: () => number
    openFilesView: () => void
    openReviewTab: () => void
  }
) {
  const toggleSidePanel = () => {
    if (chrome.sidePanelOpen()) {
      chrome.closeSidePanel()
      return
    }
    if (tabs.openFiles().length > 0) {
      chrome.openSidePanel()
      return
    }
    chrome.setFileRailOpen(true)
    tabs.openFilesView()
  }

  const toggleChangesPanel = () => {
    const activeTab = tabs.openFiles()[tabs.activeFileIdx()]
    if (chrome.sidePanelOpen() && isDiffPreviewTab(activeTab) && chrome.changesRailOpen()) {
      chrome.closeSidePanel()
      return
    }
    chrome.setChangesRailOpen(true)
    tabs.openReviewTab()
  }

  return { toggleSidePanel, toggleChangesPanel }
}

export function useWorkbenchChrome() {
  const [overviewOpen, setOverviewOpen] = createSignal(true)
  const [sidePanelOpen, setSidePanelOpenRaw] = createSignal(false)
  const [sidePanelExpanded, setSidePanelExpanded] = createSignal(false)
  const [fileRailOpen, setFileRailOpen] = createSignal(true)
  const [changesRailOpen, setChangesRailOpen] = createSignal(false)
  const [terminalOpen, setTerminalOpen] = createSignal(false)
  const [newTerminalRequest, setNewTerminalRequest] = createSignal(0)
  let terminalInitialized = false

  const openSidePanel = () => {
    setOverviewOpen(false)
    setSidePanelOpenRaw(true)
  }

  const closeSidePanel = () => {
    setSidePanelOpenRaw(false)
    setSidePanelExpanded(false)
  }

  const setSidePanelOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(sidePanelOpen()) : next
    if (resolved) openSidePanel()
    else closeSidePanel()
  }

  const toggleSidePanelExpanded = () => {
    if (!sidePanelOpen()) return
    setSidePanelExpanded((prev) => !prev)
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
    if (next) closeSidePanel()
    setOverviewOpen(next)
  }

  const toggleFileRail = () => setFileRailOpen((prev) => !prev)
  const toggleChangesRail = () => setChangesRailOpen((prev) => !prev)

  return {
    overviewOpen,
    setOverviewOpen,
    toggleOverview,
    sidePanelOpen,
    setSidePanelOpen,
    openSidePanel,
    closeSidePanel,
    sidePanelExpanded,
    setSidePanelExpanded,
    toggleSidePanelExpanded,
    fileRailOpen,
    setFileRailOpen,
    toggleFileRail,
    changesRailOpen,
    setChangesRailOpen,
    toggleChangesRail,
    terminalOpen,
    setTerminalOpen,
    newTerminalRequest,
    setNewTerminalRequest,
    openTerminal,
    toggleTerminal,
  }
}
