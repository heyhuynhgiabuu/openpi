import { createRoot, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerChipsRow } from '../src/components/composer/ComposerChipsRow'
import { TerminalSelectionAction } from '../src/components/terminal/TerminalSelectionAction'
import { useAppFileManager } from '../src/hooks/useAppFileManager'
import {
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
})
