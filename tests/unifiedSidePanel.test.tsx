import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createRoot, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSidePanelToggles, useWorkbenchChrome } from '../src/app/useWorkbenchChrome'
import { FilesEmptyPane } from '../src/components/workbench/FilesEmptyPane'
import { SidePanelHeader } from '../src/components/workbench/SidePanelHeader'
import { usePreviewTabs } from '../src/hooks/usePreviewTabs'
import {
  makeDiffPreviewTab,
  makeFilesPreviewTab,
  makeHistoryPreviewTab,
} from '../src/lib/previewTabs'

afterEach(() => cleanup())

describe('PR 1: Unified Side Panel state & components', () => {
  it('manages openFilesView, replaceFilesTab, history tab, and last-tab close callbacks', () => {
    const onTabActivated = vi.fn()
    const onLastTabClosed = vi.fn()
    let dispose: (() => void) | undefined
    const tabs = createRoot((d) => {
      dispose = d
      return usePreviewTabs({ onTabActivated, onLastTabClosed })
    })

    try {
      tabs.openFilesView()
      flush()
      expect(tabs.openFiles()).toEqual([makeFilesPreviewTab()])
      expect(onTabActivated).toHaveBeenCalledTimes(1)

      tabs.openFile('src/App.tsx')
      flush()
      expect(tabs.openFiles()).toEqual(['src/App.tsx'])
      expect(tabs.activeFileIdx()).toBe(0)

      tabs.openHistoryTab()
      flush()
      expect(tabs.openFiles()).toEqual(['src/App.tsx', makeHistoryPreviewTab()])
      expect(tabs.activeFileIdx()).toBe(1)

      // openFilesView focuses existing real file tab instead of opening an empty Files tab
      tabs.openFilesView()
      flush()
      expect(tabs.openFiles()).toEqual(['src/App.tsx', makeHistoryPreviewTab()])
      expect(tabs.activeFileIdx()).toBe(0)

      tabs.closeFile(0)
      flush()
      expect(onLastTabClosed).not.toHaveBeenCalled()
      tabs.closeFile(0)
      flush()
      expect(tabs.openFiles()).toEqual([])
      expect(onLastTabClosed).toHaveBeenCalledTimes(1)
    } finally {
      dispose?.()
    }
  })

  it('toggles Unified Side Panel and Changes rail while preserving open tabs and resetting expand', () => {
    let dispose: (() => void) | undefined
    const setup = createRoot((d) => {
      dispose = d
      const chrome = useWorkbenchChrome()
      const tabs = usePreviewTabs({
        onTabActivated: chrome.openSidePanel,
        onLastTabClosed: chrome.closeSidePanel,
      })
      const toggles = createSidePanelToggles(chrome, tabs)
      return { chrome, tabs, toggles }
    })

    try {
      // Opening Side Panel with 0 tabs closes an open Overview and opens Files tab + FileTree rail
      setup.chrome.toggleOverview()
      flush()
      expect(setup.chrome.overviewOpen()).toBe(true)
      setup.toggles.toggleSidePanel()
      flush()
      expect(setup.chrome.sidePanelOpen()).toBe(true)
      expect(setup.chrome.overviewOpen()).toBe(false)
      expect(setup.chrome.fileRailOpen()).toBe(true)
      expect(setup.tabs.openFiles()).toEqual([makeFilesPreviewTab()])

      // Expanding and then closing resets expanded state while preserving tabs
      setup.chrome.toggleSidePanelExpanded()
      flush()
      expect(setup.chrome.sidePanelExpanded()).toBe(true)
      setup.toggles.toggleSidePanel()
      flush()
      expect(setup.chrome.sidePanelOpen()).toBe(false)
      expect(setup.chrome.sidePanelExpanded()).toBe(false)
      expect(setup.tabs.openFiles()).toEqual([makeFilesPreviewTab()])

      // Smart toggleChangesPanel opens Review with Changes rail expanded
      setup.toggles.toggleChangesPanel()
      flush()
      expect(setup.chrome.sidePanelOpen()).toBe(true)
      expect(setup.chrome.changesRailOpen()).toBe(true)
      expect(setup.tabs.openFiles()[setup.tabs.activeFileIdx()]).toBe(makeDiffPreviewTab())

      // Repeating toggleChangesPanel when already on Review + Changes rail closes Side Panel
      setup.toggles.toggleChangesPanel()
      flush()
      expect(setup.chrome.sidePanelOpen()).toBe(false)
    } finally {
      dispose?.()
    }
  })

  it('renders SidePanelHeader with Expand and Close Side Panel buttons', async () => {
    const onToggleExpanded = vi.fn()
    const onCloseSidePanel = vi.fn()
    render(() => (
      <SidePanelHeader
        files={[makeDiffPreviewTab(), 'README.md']}
        activeIndex={1}
        expanded={false}
        onSelect={vi.fn()}
        onCloseTab={vi.fn()}
        onNewTab={vi.fn()}
        onToggleExpanded={onToggleExpanded}
        onCloseSidePanel={onCloseSidePanel}
      />
    ))

    const expandBtn = screen.getByRole('button', { name: /Expand side panel/i })
    const closeBtn = screen.getByRole('button', { name: /Close side panel/i })
    fireEvent.click(expandBtn)
    fireEvent.click(closeBtn)
    await Promise.resolve()
    expect(onToggleExpanded).toHaveBeenCalledTimes(1)
    expect(onCloseSidePanel).toHaveBeenCalledTimes(1)
  })

  it('renders FilesEmptyPane with rail toggle and quick-open trigger', async () => {
    const onToggleFileRail = vi.fn()
    const onRequestFileSearch = vi.fn()
    render(() => (
      <FilesEmptyPane
        workspaceName="openpi"
        fileRailOpen={true}
        onToggleFileRail={onToggleFileRail}
        onRequestFileSearch={onRequestFileSearch}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: /Toggle workspace files rail/i }))
    fireEvent.click(screen.getByRole('button', { name: /Quick open file/i }))
    await Promise.resolve()
    expect(onToggleFileRail).toHaveBeenCalledTimes(1)
    expect(onRequestFileSearch).toHaveBeenCalledTimes(1)
  })
})
