import { fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { describe, expect, it } from 'vitest'
import {
  McpStdioConfirmDialog,
  type McpStdioConfirmTarget,
} from '../src/components/customizations/McpStdioConfirmDialog'

describe('McpStdioConfirmDialog focus management', () => {
  it('moves focus into the dialog, traps Tab/Shift+Tab, and restores focus on close', async () => {
    const sampleTarget: McpStdioConfirmTarget = {
      title: 'Enable local MCP server',
      name: 'demo',
      command: 'sh',
      args: ['-c', 'mcp-server --token secret'],
      actionNote: 'Runs locally.',
    }
    const [target, setTarget] = createSignal<McpStdioConfirmTarget | null>(null)

    const { getByRole } = render(() => (
      <div>
        <button type="button" onClick={() => setTarget(sampleTarget)}>
          Open dialog
        </button>
        <McpStdioConfirmDialog
          target={target()}
          onConfirm={() => setTarget(null)}
          onCancel={() => setTarget(null)}
        />
      </div>
    ))

    const trigger = getByRole('button', { name: 'Open dialog' })
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    await fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('sh -c [REDACTED]')

    await Promise.resolve()
    expect(dialog.contains(document.activeElement)).toBe(true)

    const cancelBtn = getByRole('button', { name: 'Cancel' })
    const confirmBtn = getByRole('button', { name: 'Allow & continue' })

    // Shift+Tab from dialog container wraps to the last button.
    await fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirmBtn)

    // Tab from the last button wraps back to the first button.
    await fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(cancelBtn)

    // Escape closes the dialog and restores focus to the trigger.
    await fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('prevents default on Escape while busy without closing the dialog', async () => {
    const sampleTarget: McpStdioConfirmTarget = {
      title: 'Enable local MCP server',
      name: 'demo',
      command: 'npx',
      args: ['-y', 'demo-mcp'],
      actionNote: 'Runs locally.',
    }
    const [target, setTarget] = createSignal<McpStdioConfirmTarget | null>(sampleTarget)
    render(() => (
      <McpStdioConfirmDialog
        target={target()}
        busy={true}
        onConfirm={() => setTarget(null)}
        onCancel={() => setTarget(null)}
      />
    ))

    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      bubbles: true,
    })
    document.dispatchEvent(escEvent)
    expect(escEvent.defaultPrevented).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})
