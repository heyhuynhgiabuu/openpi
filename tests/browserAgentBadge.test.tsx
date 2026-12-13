// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BrowserToolbar } from '../src/components/browser/BrowserToolbar'
import { usePreviewTabs } from '../src/hooks/usePreviewTabs'
import { makeBrowserTab, makeNewPreviewTab } from '../src/lib/previewTabs'
import type { BrowserAgentState } from '../src/lib/ipc'

const toolbarProps = {
  state: () => null,
  blockedReason: () => null,
  onNavigate: () => {},
  onHistory: () => {},
  onDevice: () => {},
  onDevTools: () => {},
  picking: () => false,
  onPickToggle: () => {},
}

describe('browser agent badge', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  it('shows badge + Stop only while the agent controls', () => {
    const onStop = vi.fn()
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => <BrowserToolbar {...toolbarProps} agentControlling={() => true} onStopAgent={onStop} />,
      container
    )
    const badge = container.querySelector('.browser-agent-badge')
    expect(badge).toBeTruthy()
    expect(badge?.textContent).toContain('Agent is controlling')
    const stop = container.querySelector<HTMLButtonElement>('.browser-agent-stop')
    expect(stop).toBeTruthy()
    stop?.click()
    expect(onStop).toHaveBeenCalled()
  })

  it('hides the badge when not controlling', () => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <BrowserToolbar {...toolbarProps} agentControlling={() => false} onStopAgent={() => {}} />
      ),
      container
    )
    expect(container.querySelector('.browser-agent-badge')).toBeNull()
  })
})

describe('browser tab auto-open on agent control', () => {
  const originalOpenPi = window.openpi
  afterEach(() => {
    ;(window as unknown as { openpi: unknown }).openpi = originalOpenPi
  })

  it('opens the browser tab when control starts and it is not open', () => {
    let listener: ((s: BrowserAgentState) => void) | null = null
    const fake = {
      browser: {
        onBrowserAgentState: (cb: (s: BrowserAgentState) => void) => {
          listener = cb
          return () => {}
        },
      },
    }
    ;(window as unknown as { openpi: unknown }).openpi = fake
    const root = createRoot((dispose) => ({ tabs: usePreviewTabs(), dispose }))
    try {
      root.tabs.setOpenFiles([makeNewPreviewTab()])
      root.tabs.setActiveFileIdx(0)
      flush()
      expect(listener).not.toBeNull()
      const fire = (s: BrowserAgentState) => listener?.(s)
      fire({ type: 'controlling', conversationId: 7 })
      flush()
      expect(root.tabs.openFiles()).toContain(makeBrowserTab())
      // Second event while open → no duplicate.
      fire({ type: 'controlling', conversationId: 7 })
      flush()
      expect(root.tabs.openFiles().filter((t) => t === makeBrowserTab())).toHaveLength(1)
      // Idle event → nothing happens.
      fire({ type: 'idle' })
      flush()
    } finally {
      root.dispose()
    }
  })
})
