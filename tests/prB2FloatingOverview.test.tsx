import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createRoot } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useWorkbenchChrome } from '../src/app/useWorkbenchChrome'
import { QueueList } from '../src/components/composer/QueueList'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'
import { OverviewCard } from '../src/components/workbench/OverviewCard'

afterEach(() => cleanup())

describe('PR B2: TopBarMoreMenu & QueueList', () => {
  it('opens TopBarMoreMenu, dispatches Rename/Pin/Archive/Copy, and closes on Escape', async () => {
    const onRename = vi.fn()
    const onTogglePin = vi.fn()
    const onArchive = vi.fn()
    const onNewSession = vi.fn()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(() => (
      <TopBarMoreMenu
        sessionName="Resolving PR B2"
        sessionPath="/tmp/sessions/sess-42.jsonl"
        workspacePath="/Users/dev/openpi"
        isPinned={false}
        onRename={onRename}
        onTogglePin={onTogglePin}
        onArchive={onArchive}
        onNewSession={onNewSession}
      />
    ))

    const trigger = screen.getByRole('button', { name: /More session actions/i })
    fireEvent.click(trigger)
    await Promise.resolve()
    expect(screen.getByRole('menu')).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /^Rename$/i }))
    await Promise.resolve()
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(trigger)
    await Promise.resolve()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Pin$/i }))
    await Promise.resolve()
    expect(onTogglePin).toHaveBeenCalledTimes(1)

    fireEvent.click(trigger)
    await Promise.resolve()
    fireEvent.click(screen.getByRole('menuitem', { name: /^Archive$/i }))
    await Promise.resolve()
    expect(onArchive).toHaveBeenCalledTimes(1)

    fireEvent.click(trigger)
    await Promise.resolve()
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy Workspace Path/i }))
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledWith('/Users/dev/openpi')

    fireEvent.click(trigger)
    await Promise.resolve()
    expect(screen.getByRole('menu')).toBeTruthy()
    const globalEscape = vi.fn()
    window.addEventListener('keydown', globalEscape)
    try {
      fireEvent.keyDown(window, { key: 'Escape' })
      await Promise.resolve()
      expect(screen.queryByRole('menu')).toBeNull()
      expect(globalEscape).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', globalEscape)
    }
  })

  it('closes Overview when opening the Unified Side Panel via useWorkbenchChrome', async () => {
    let dispose: (() => void) | undefined
    const chrome = createRoot((d) => {
      dispose = d
      return useWorkbenchChrome()
    })
    try {
      expect(chrome.overviewOpen()).toBe(false)
      expect(chrome.sidePanelOpen()).toBe(false)

      chrome.toggleOverview()
      await Promise.resolve()
      expect(chrome.overviewOpen()).toBe(true)

      chrome.openSidePanel()
      await Promise.resolve()
      expect(chrome.sidePanelOpen()).toBe(true)
      expect(chrome.overviewOpen()).toBe(false)

      chrome.toggleSidePanelExpanded()
      await Promise.resolve()
      expect(chrome.sidePanelExpanded()).toBe(true)

      chrome.toggleOverview()
      await Promise.resolve()
      expect(chrome.overviewOpen()).toBe(true)
      expect(chrome.sidePanelOpen()).toBe(true)
      expect(chrome.sidePanelExpanded()).toBe(false)

      chrome.setSidePanelOpen(true)
      await Promise.resolve()
      expect(chrome.overviewOpen()).toBe(false)
      expect(chrome.sidePanelOpen()).toBe(true)
    } finally {
      dispose?.()
    }
  })

  it('renders QueueList with count, subtitle, and collapsible body', async () => {
    render(() => <QueueList steeringQueue={[]} followUpQueue={['Follow up after tests finish']} />)

    expect(screen.getByText('Queued Messages')).toBeTruthy()
    expect(screen.getByText('Sends after agent finishes working')).toBeTruthy()
    expect(screen.getByText('Follow up after tests finish')).toBeTruthy()

    const header = screen.getByRole('button', { name: /Queued Messages/i })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(header)
    await Promise.resolve()
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Follow up after tests finish')).toBeNull()
  })

  it('toggles OverviewCard sections via Customize Sections menu', async () => {
    localStorage.removeItem('overview_sections')
    render(() => (
      <OverviewCard
        changeCount={1}
        reviewChangeCount={0}
        subagents={[]}
        onOpenReview={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenChanges={vi.fn()}
        onOpenHistory={vi.fn()}
        onOpenFileSearch={vi.fn()}
        onOpenTerminal={vi.fn()}
        onOpenSideQuestion={vi.fn()}
        onOpenSubagent={vi.fn()}
      />
    ))

    expect(screen.getByRole('button', { name: /^Terminal$/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Customize Overview sections/i }))
    await Promise.resolve()

    const terminalToggle = screen.getByRole('menuitemcheckbox', { name: /^Terminal$/i })
    expect(terminalToggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(terminalToggle)
    await Promise.resolve()
    expect(terminalToggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('button', { name: /^Terminal$/i })).toBeNull()
  })

  it('closes Overview via X button and card-scoped Escape after closing open menu first', async () => {
    const onClose = vi.fn()
    render(() => (
      <OverviewCard
        changeCount={0}
        reviewChangeCount={0}
        subagents={[]}
        onOpenReview={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenChanges={vi.fn()}
        onOpenHistory={vi.fn()}
        onOpenFileSearch={vi.fn()}
        onOpenTerminal={vi.fn()}
        onOpenSideQuestion={vi.fn()}
        onOpenSubagent={vi.fn()}
        onClose={onClose}
      />
    ))

    const card = screen.getByRole('complementary', { name: 'Overview Panel' })
    fireEvent.click(screen.getByRole('button', { name: 'Customize Overview sections' }))
    await Promise.resolve()
    expect(screen.getByRole('menu', { name: 'Customize Sections' })).toBeTruthy()

    fireEvent.keyDown(card, { key: 'Escape' })
    await Promise.resolve()
    expect(screen.queryByRole('menu', { name: 'Customize Sections' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(card, { key: 'Escape' })
    await Promise.resolve()
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Close Overview panel' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
