import { createRoot, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useExtensionUiDialog } from '../src/hooks/useExtensionUiDialog'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import type { SessionEvent } from '../src/lib/ipc'

function stubBridge() {
  let onRequest: ((request: ExtensionUiRequest) => void) | undefined
  let onEvent: ((event: SessionEvent) => void) | undefined
  const resolveExtensionUi = vi.fn()
  vi.stubGlobal('openpi', {
    onExtensionUiRequest: (cb: (request: ExtensionUiRequest) => void) => {
      onRequest = cb
      return () => {}
    },
    onSessionEvent: (cb: (event: SessionEvent) => void) => {
      onEvent = cb
      return () => {}
    },
    resolveExtensionUi,
  })
  return {
    request: (request: ExtensionUiRequest) => onRequest?.(request),
    event: (event: SessionEvent) => onEvent?.(event),
    resolveExtensionUi,
  }
}

async function setup() {
  const bridge = stubBridge()
  const root = createRoot((dispose) => ({ dialog: useExtensionUiDialog(), dispose }))
  // onSettled subscribes after the root's flush.
  flush()
  return { bridge, root }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('extension ui dialog lifecycle', () => {
  it('shows a request and clears it when its prompt ends', async () => {
    const { bridge, root } = await setup()

    bridge.request({ id: 'a', method: 'confirm', title: 'Allow?' })
    flush()
    expect(root.dialog.request()?.id).toBe('a')

    bridge.event({ type: 'ui_prompt_end', id: 'a', kind: 'confirm', title: 'Allow?' })
    flush()

    expect(root.dialog.request()).toBeNull()
    root.dispose()
  })

  it('keeps a dialog whose prompt is still pending', async () => {
    const { bridge, root } = await setup()

    bridge.request({ id: 'a', method: 'confirm', title: 'Allow?' })
    flush()
    bridge.event({ type: 'ui_prompt_end', id: 'other', kind: 'confirm', title: 'Other?' })
    flush()

    expect(root.dialog.request()?.id).toBe('a')
    root.dispose()
  })

  it('ignores session events that are not prompt events', async () => {
    const { bridge, root } = await setup()

    bridge.request({ id: 'a', method: 'confirm', title: 'Allow?' })
    flush()
    bridge.event({ type: 'turn_end', turnIndex: 1, message: {}, toolResults: [] })
    flush()

    expect(root.dialog.request()?.id).toBe('a')
    root.dispose()
  })

  it('queues parallel gates FIFO without overwriting and preserves durable gate:* on unmount', async () => {
    const { bridge, root } = await setup()

    bridge.request({ id: 'gate:1:10:policy:c1', method: 'confirm', title: 'First?' })
    bridge.request({ id: 'gate:1:11:policy:c2', method: 'confirm', title: 'Second?' })
    flush()
    expect(root.dialog.request()?.id).toBe('gate:1:10:policy:c1')

    root.dialog.respond({ confirmed: true })
    flush()
    expect(root.dialog.request()?.id).toBe('gate:1:11:policy:c2')

    // Unmounting (e.g. renderer reload Cmd+R) must NOT auto-cancel durable `gate:*`.
    bridge.resolveExtensionUi.mockClear()
    root.dispose()
    expect(bridge.resolveExtensionUi).not.toHaveBeenCalled()
  })
})
