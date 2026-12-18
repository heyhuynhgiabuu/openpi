import { createRoot, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerChipsRow } from '../src/components/composer/ComposerChipsRow'
import { TerminalSelectionAction } from '../src/components/terminal/TerminalSelectionAction'
import { attachTerminalSelectionBridge } from '../src/components/terminal/terminalSelectionBridge'
import { useAppFileManager } from '../src/hooks/useAppFileManager'
import {
  activeTerminalSelection,
  addTerminalSelection,
  clearActiveTerminalSelection,
  clearTerminalSelections,
  setActiveTerminalSelection,
  terminalSelections,
} from '../src/lib/terminalSelection'

afterEach(() => {
  clearTerminalSelections()
  clearActiveTerminalSelection()
  flush()
  document.body.innerHTML = ''
})

describe('Terminal selection composer UI & file manager consumption', () => {
  it('renders and removes TerminalSelectionChip inside ComposerChipsRow', () => {
    addTerminalSelection({
      text: 'Error: ECONNREFUSED\n  at net.ts:42',
      cwd: '/repo',
      label: 'zsh',
    })
    flush()
    const host = document.createElement('div')
    document.body.appendChild(host)

    const dispose = render(
      () => (
        <ComposerChipsRow
          agentMentions={[]}
          loadedSkills={[]}
          attachedFiles={[]}
          lineComments={[]}
          browserElements={[]}
          browserSelections={[]}
          browserConsole={null}
          attachedImages={[]}
          onRemoveAgent={() => {}}
          onRemoveSkill={() => {}}
          onRemoveFile={() => {}}
          onRemoveLineComment={() => {}}
          onRemoveBrowserElement={() => {}}
          onRemoveBrowserSelection={() => {}}
          onRemoveBrowserConsole={() => {}}
          onRemoveImage={() => {}}
        />
      ),
      host
    )
    flush()

    const chip = host.querySelector('.terminal-selection-chip')
    expect(chip?.textContent).toContain('Error: ECONNREFUSED (+1L)')
    const removeBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove terminal selection"]'
    )
    expect(removeBtn).not.toBeNull()
    removeBtn?.click()
    flush()
    expect(terminalSelections()).toHaveLength(0)
    dispose()
  })

  it('prevents mousedown focus steal and emits selection on TerminalSelectionAction click', () => {
    setActiveTerminalSelection({ tabId: 'term-1', text: 'npm test failed', cwd: '/repo' })
    flush()
    const onAddSelection = vi.fn()
    const host = document.createElement('div')
    document.body.appendChild(host)

    const dispose = render(
      () => <TerminalSelectionAction activeTabId="term-1" onAddSelection={onAddSelection} />,
      host
    )
    flush()

    const btn = host.querySelector<HTMLButtonElement>('.terminal-selection-add-btn')
    expect(btn).not.toBeNull()
    const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    btn?.dispatchEvent(md)
    expect(md.defaultPrevented).toBe(true)

    btn?.click()
    expect(onAddSelection).toHaveBeenCalledWith('npm test failed')
    dispose()
  })

  it('allows sending with only a terminal selection chip and consumes it into prompt prefix', async () => {
    const send = vi.fn()
    addTerminalSelection({ text: 'TypeError: x is undefined', cwd: '/repo', label: 'zsh' })

    const dispose = createRoot((d) => {
      const fm = useAppFileManager({
        cwd: () => '/repo',
        input: () => '',
        send,
        sessionKey: () => 'durable:1',
      })
      void fm.handleSend()
      return d
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toContain('<terminal_selection cwd="/repo" label="zsh">')
    expect(send.mock.calls[0]?.[0]).toContain('TypeError: x is undefined')
    expect(terminalSelections()).toHaveLength(0)
    dispose()
  })

  it('preserves terminal selections added while an earlier send awaits file reads', async () => {
    let resolveRead: ((value: { content: string } | null) => void) | undefined
    const prevOpenpi = window.openpi
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        readFile: vi.fn(
          () =>
            new Promise<{ content: string } | null>((resolve) => {
              resolveRead = resolve
            })
        ),
      },
    })
    const send = vi.fn()
    addTerminalSelection({ text: 'first selection', cwd: '/repo' })

    let fm: ReturnType<typeof useAppFileManager> | undefined
    const dispose = createRoot((d) => {
      fm = useAppFileManager({
        cwd: () => '/repo',
        input: () => 'hi',
        send,
        sessionKey: () => 'durable:1',
      })
      return d
    })
    try {
      fm?.addAttachedFile('README.md')
      flush()
      void fm?.handleSend()
      await Promise.resolve()
      // User adds a new terminal selection while README.md is still being read.
      addTerminalSelection({ text: 'second selection for next turn', cwd: '/repo' })
      flush()
      resolveRead?.({ content: '# Readme' })
      await new Promise((r) => setTimeout(r, 0))
      flush()

      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]?.[0]).toContain('first selection')
      expect(send.mock.calls[0]?.[0]).not.toContain('second selection for next turn')
      expect(terminalSelections().map((s) => s.text)).toEqual(['second selection for next turn'])
    } finally {
      dispose()
      Object.defineProperty(window, 'openpi', { configurable: true, value: prevOpenpi })
    }
  })

  it('restores activeTerminalSelection via bridge sync() when a hidden terminal becomes visible again', () => {
    let visible = true
    const fakeTerm = {
      hasSelection: () => true,
      getSelection: () => 'persisted selection',
      clearSelection: vi.fn(),
      onSelectionChange: () => ({ dispose: () => {} }),
      attachCustomKeyEventHandler: () => {},
    }
    const bridge = attachTerminalSelectionBridge({
      // SAFETY: test double implements the Terminal subset read by attachTerminalSelectionBridge.
      term: fakeTerm as never,
      tabId: 'term-1',
      getCwd: () => '/repo',
      getLabel: () => 'zsh',
      isVisible: () => visible,
      isDisposed: () => false,
    })
    bridge.sync()
    flush()
    expect(activeTerminalSelection()?.text).toBe('persisted selection')

    // Tab hidden -> cleared by TerminalPane effect cleanup.
    visible = false
    clearActiveTerminalSelection('term-1')
    flush()
    expect(activeTerminalSelection()).toBeNull()

    // Tab becomes visible again -> sync() restores Add to chat action.
    visible = true
    bridge.sync()
    flush()
    expect(activeTerminalSelection()?.text).toBe('persisted selection')
    bridge.dispose()
  })
})
