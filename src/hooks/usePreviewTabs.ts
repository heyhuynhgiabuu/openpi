import { createSignal, flush, onCleanup } from 'solid-js'
import { isLoopbackHttpUrl, OPEN_BROWSER_URL_EVENT } from '../lib/localBrowserUrl'
import {
  isDiffPreviewTab,
  isFilesPreviewTab,
  isNewPreviewTab,
  isSpecialPreviewTab,
  isSubagentPreviewTab,
  makeDiffPreviewTab,
  makeFilesPreviewTab,
  makeHistoryPreviewTab,
  makeNewPreviewTab,
  makeBrowserTab,
  makeSideQuestionTab,
  makeSubagentPreviewTab,
  activeIndexAfterClose,
} from '../lib/previewTabs'

export interface PendingBrowserUrl {
  url: string
  nonce: number
}

export interface UsePreviewTabsOptions {
  onTabActivated?: () => void
  onLastTabClosed?: () => void
  onActiveDiffTabClosed?: () => void
}

export function usePreviewTabs(options: UsePreviewTabsOptions = {}) {
  const [openFiles, setOpenFiles] = createSignal<string[]>([])
  const [activeFileIdx, setActiveFileIdx] = createSignal(0)

  const selectPreviewTab = (
    tab: string,
    opts?: {
      replaceNewTab?: boolean
      replaceFilesTab?: boolean
      replaceActiveSubagent?: boolean
    }
  ) => {
    const files = openFiles()
    const currentIdx = activeFileIdx()
    const currentTab = files[currentIdx]
    const existing = files.indexOf(tab)
    const shouldReplaceCurrent =
      (opts?.replaceNewTab && isNewPreviewTab(currentTab)) ||
      (opts?.replaceFilesTab && isFilesPreviewTab(currentTab))

    if (existing >= 0) {
      if (shouldReplaceCurrent && existing !== currentIdx) {
        const nextFiles = files.filter((_, i) => i !== currentIdx)
        setOpenFiles(nextFiles)
        setActiveFileIdx(existing > currentIdx ? existing - 1 : existing)
        options.onTabActivated?.()
        return
      }
      setActiveFileIdx(existing)
      options.onTabActivated?.()
      return
    }

    if (shouldReplaceCurrent || (opts?.replaceActiveSubagent && isSubagentPreviewTab(currentTab))) {
      const nextFiles = files.map((f, i) => (i === currentIdx ? tab : f))
      setOpenFiles(nextFiles)
      setActiveFileIdx(currentIdx)
      options.onTabActivated?.()
      return
    }

    const newFiles = [...files, tab]
    setOpenFiles(newFiles)
    setActiveFileIdx(newFiles.length - 1)
    options.onTabActivated?.()
  }

  const openFile = (relPath: string) => {
    selectPreviewTab(relPath, { replaceNewTab: true, replaceFilesTab: true })
  }

  const openFilesTab = () => {
    selectPreviewTab(makeFilesPreviewTab(), { replaceNewTab: true })
  }

  const openFilesView = () => {
    const files = openFiles()
    const current = files[activeFileIdx()]
    if (current && !isSpecialPreviewTab(current)) {
      options.onTabActivated?.()
      return
    }
    for (let i = files.length - 1; i >= 0; i--) {
      if (!isSpecialPreviewTab(files[i])) {
        setActiveFileIdx(i)
        options.onTabActivated?.()
        return
      }
    }
    openFilesTab()
  }

  const openReviewTab = () => {
    selectPreviewTab(makeDiffPreviewTab(), { replaceNewTab: true })
  }

  const openHistoryTab = () => {
    selectPreviewTab(makeHistoryPreviewTab(), { replaceNewTab: true })
  }

  const openNewTab = () => {
    selectPreviewTab(makeNewPreviewTab())
  }

  const openSideQuestionTab = () => {
    selectPreviewTab(makeSideQuestionTab(), { replaceNewTab: true })
  }

  const openBrowserTab = () => {
    selectPreviewTab(makeBrowserTab(), { replaceNewTab: true })
  }

  // Loopback link clicks from the conversation arrive as a document event —
  // the nonce re-fires navigation when the same URL is clicked twice.
  let browserUrlNonce = 0
  const [pendingBrowserUrl, setPendingBrowserUrl] = createSignal<PendingBrowserUrl | null>(null)

  const openBrowserUrl = (url: string) => {
    browserUrlNonce += 1
    setPendingBrowserUrl({ url, nonce: browserUrlNonce })
    openBrowserTab()
  }

  const consumePendingBrowserUrl = (nonce: number) => {
    setPendingBrowserUrl((cur) => (cur?.nonce === nonce ? null : cur))
  }

  const onOpenBrowserUrl = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'string') return
    if (!isLoopbackHttpUrl(event.detail)) return
    event.preventDefault()
    openBrowserUrl(event.detail)
  }
  document.addEventListener(OPEN_BROWSER_URL_EVENT, onOpenBrowserUrl)
  onCleanup(() => document.removeEventListener(OPEN_BROWSER_URL_EVENT, onOpenBrowserUrl))

  // When the agent takes control of the guest browser, surface the tab.
  const offAgentState = window.openpi?.browser?.onBrowserAgentState?.((s) => {
    // Always (re)open — selectPreviewTab dedupes an existing tab and activates it.
    if (s.type === 'controlling') openBrowserTab()
  })
  if (offAgentState) onCleanup(offAgentState)

  const openSubagentTab = (childConversationId: number, replaceActiveSubagent = false) => {
    selectPreviewTab(makeSubagentPreviewTab(childConversationId), {
      replaceNewTab: true,
      replaceActiveSubagent,
    })
  }

  const closeFile = (idx: number) => {
    const before = openFiles()
    const closing = before[idx]
    const newFiles = before.filter((_, i) => i !== idx)
    setOpenFiles(newFiles)
    if (isDiffPreviewTab(closing) && idx === activeFileIdx()) {
      options.onActiveDiffTabClosed?.()
    }
    if (newFiles.length > 0) {
      setActiveFileIdx((prev) => activeIndexAfterClose(before, prev, newFiles))
    } else {
      setActiveFileIdx(0)
      options.onLastTabClosed?.()
    }
  }

  const closeTabById = (tabId: string) => {
    const idx = openFiles().indexOf(tabId)
    if (idx >= 0) closeFile(idx)
  }

  const closeDeletedFilePreviews = (relPath: string, isDir: boolean) => {
    const prefix = `${relPath.replace(/\/+$/, '')}/`
    const before = openFiles()
    const newFiles = before.filter(
      (file) =>
        isSpecialPreviewTab(file) || (file !== relPath && !(isDir && file.startsWith(prefix)))
    )
    if (newFiles.length === before.length) return
    setOpenFiles(newFiles)
    if (newFiles.length > 0) {
      setActiveFileIdx((prev) => activeIndexAfterClose(before, prev, newFiles))
    } else {
      setActiveFileIdx(0)
      options.onLastTabClosed?.()
    }
  }

  const renameFileInPreviews = (oldPath: string, newPath: string) => {
    if (oldPath === newPath) return
    const renamed = (f: string): string | null => {
      if (isSpecialPreviewTab(f)) return null
      if (f === oldPath) return newPath
      if (f.startsWith(`${oldPath}/`)) return newPath + f.slice(oldPath.length)
      return null
    }
    const before = openFiles()
    const targets = new Set(before.map(renamed).filter((f): f is string => f !== null))
    if (targets.size === 0) return
    const newFiles = before.flatMap((f) => {
      const r = renamed(f)
      return r !== null ? [r] : targets.has(f) ? [] : [f]
    })
    const active = before[activeFileIdx()]
    const nextActive = active === undefined ? undefined : (renamed(active) ?? active)
    if (before.some((f) => renamed(f) === null && targets.has(f))) {
      // The rename lands on a stale tab id: drop it and flush first so keyed-by-path panes
      // for the old content dispose before the target id mounts again.
      setOpenFiles(before.filter((f) => !targets.has(f) || renamed(f) !== null))
      flush()
    }
    setOpenFiles(newFiles)
    setActiveFileIdx(Math.max(0, nextActive === undefined ? 0 : newFiles.indexOf(nextActive)))
  }

  return {
    openFiles,
    activeFileIdx,
    setOpenFiles,
    setActiveFileIdx,
    selectPreviewTab,
    openFile,
    openFilesTab,
    openFilesView,
    openReviewTab,
    openHistoryTab,
    openNewTab,
    openSideQuestionTab,
    openBrowserTab,
    openBrowserUrl,
    pendingBrowserUrl,
    consumePendingBrowserUrl,
    openSubagentTab,
    closeTabById,
    closeFile,
    closeDeletedFilePreviews,
    renameFileInPreviews,
  }
}
