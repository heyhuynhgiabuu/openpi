import { describe, expect, it, vi } from 'vitest'

import { createBrowserAgentBridge } from '../electron/services/browser/browserAgentBridge'
import type { BrowserViewController } from '../electron/services/browser/browserView'
import { registerBrowserIpc } from '../electron/ipc/browser'
import type { BrowserAgentState } from '../src/lib/ipc'
import { IPC } from '../src/lib/ipc'

function fakeController(releaseOwner: (owner: string, reason?: string) => void = () => undefined) {
  // SAFETY: only `cdp().releaseOwner` is exercised by the bridge in these tests.
  return { cdp: () => ({ releaseOwner }) } as unknown as BrowserViewController
}

function harness(controller: BrowserViewController | null = fakeController()) {
  const emitted: BrowserAgentState[] = []
  const bridge = createBrowserAgentBridge({
    getController: () => controller,
    emit: (s) => emitted.push(s),
  })
  return { bridge, emitted }
}

describe('browserAgentBridge', () => {
  it('locks to one conversation; same conversation re-enters', () => {
    const { bridge, emitted } = harness()
    expect(bridge.acquireControl(7)).toEqual({ type: 'ok' })
    expect(emitted).toEqual([{ controlling: true, conversationId: 7 }])
    expect(bridge.acquireControl(8)).toEqual({
      type: 'blocked',
      reason: 'Another conversation (7) is controlling the browser',
    })
    expect(bridge.acquireControl(7)).toEqual({ type: 'ok' })
    expect(emitted).toHaveLength(1)
    expect(bridge.isAgentControlling()).toBe(true)
    expect(bridge.controllingConversationId()).toBe(7)
  })

  it('release clears the lock, grants, and emits', () => {
    const { bridge, emitted } = harness()
    bridge.acquireControl(7)
    bridge.grantsFor(7).add('https://example.com')
    bridge.releaseControl(7)
    expect(bridge.isAgentControlling()).toBe(false)
    expect(emitted).toEqual([{ controlling: true, conversationId: 7 }, { controlling: false }])
    // Grants were cleared: the set is rebuilt empty.
    expect(bridge.grantsFor(7).size).toBe(0)
    // A different conversation may now take control.
    expect(bridge.acquireControl(8)).toEqual({ type: 'ok' })
  })

  it('ignores releases from a non-controlling conversation', () => {
    const { bridge, emitted } = harness()
    bridge.acquireControl(7)
    bridge.releaseControl(8)
    expect(bridge.controllingConversationId()).toBe(7)
    expect(emitted).toHaveLength(1)
  })

  it('user-stop releases the agent cdp session and the lock', () => {
    const releaseOwner = vi.fn()
    const { bridge, emitted } = harness(fakeController(releaseOwner))
    bridge.acquireControl(9)
    bridge.releaseControl('user-stop')
    expect(bridge.isAgentControlling()).toBe(false)
    expect(releaseOwner).toHaveBeenCalledWith('agent', 'user stopped the agent')
    expect(emitted).toEqual([{ controlling: true, conversationId: 9 }, { controlling: false }])
  })

  it('exposes the current controller', () => {
    const controller = fakeController()
    const { bridge } = harness(controller)
    expect(bridge.controller()).toBe(controller)
  })
})

describe('BROWSER_AGENT_STOP IPC', () => {
  it('invokes the bridge release with user-stop', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    // SAFETY: minimal IpcMain-shaped fake capturing handle registrations.
    const ipcMain = {
      handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
      on: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
    } as never
    const releaseControl = vi.fn()
    const bridge = {
      acquireControl: vi.fn(),
      releaseControl,
      isAgentControlling: vi.fn(() => false),
      controllingConversationId: vi.fn(() => null),
      controller: vi.fn(() => null),
      grantsFor: vi.fn(() => new Set<string>()),
    }
    registerBrowserIpc({
      ipcMain,
      getMainWindow: () => null,
      getController: () => null,
      agentBridge: bridge,
    })
    const stop = handlers.get(IPC.BROWSER_AGENT_STOP)
    if (!stop) throw new Error('BROWSER_AGENT_STOP handler not registered')
    await stop({})
    expect(releaseControl).toHaveBeenCalledWith('user-stop')
  })
})
