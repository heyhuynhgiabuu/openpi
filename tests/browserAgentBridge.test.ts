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
    expect(emitted).toEqual([{ type: 'controlling', conversationId: 7 }])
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
    expect(emitted).toEqual([{ type: 'controlling', conversationId: 7 }, { type: 'idle' }])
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
    expect(emitted).toEqual([{ type: 'controlling', conversationId: 9 }, { type: 'idle' }])
  })

  it('exposes the current controller', () => {
    const controller = fakeController()
    const { bridge } = harness(controller)
    expect(bridge.controller()).toBe(controller)
  })

  it('user-stop marks the conversation stopped; it cannot re-seize control', () => {
    const { bridge } = harness()
    bridge.acquireControl(9)
    bridge.releaseControl('user-stop')
    expect(bridge.acquireControl(9)).toEqual({
      type: 'blocked',
      reason: 'The user stopped browser control for this run',
    })
    // Another conversation is unaffected.
    expect(bridge.acquireControl(10)).toEqual({ type: 'ok' })
  })

  it('releaseControl(conversationId) releases the agent cdp session too', () => {
    const releaseOwner = vi.fn()
    const { bridge } = harness(fakeController(releaseOwner))
    bridge.acquireControl(7)
    bridge.releaseControl(7)
    expect(bridge.isAgentControlling()).toBe(false)
    expect(releaseOwner).toHaveBeenCalledWith('agent', 'browser control released')
  })

  it('endRun releases the agent cdp session when control was held', () => {
    const releaseOwner = vi.fn()
    const { bridge } = harness(fakeController(releaseOwner))
    bridge.acquireControl(9)
    bridge.endRun(9)
    expect(bridge.isAgentControlling()).toBe(false)
    expect(releaseOwner).toHaveBeenCalledWith('agent', 'agent run ended')
  })

  it('endRun releases held control and clears the stopped mark', () => {
    const { bridge, emitted } = harness()
    bridge.acquireControl(9)
    bridge.releaseControl('user-stop')
    bridge.endRun(9)
    expect(bridge.acquireControl(9)).toEqual({ type: 'ok' })
    bridge.endRun(9)
    expect(bridge.isAgentControlling()).toBe(false)
    expect(emitted.at(-1)).toEqual({ type: 'idle' })
  })

  it('agentNavigationCheck defers to user policy when not controlling', () => {
    const { bridge } = harness()
    expect(bridge.agentNavigationCheck('https://external.example/')).toEqual({ type: 'allow' })
    expect(bridge.drainNavNotes(1)).toEqual([])
  })

  it('agentNavigationCheck blocks ungranted external origins and records a note', () => {
    const { bridge } = harness()
    bridge.acquireControl(7)
    expect(bridge.agentNavigationCheck('http://127.0.0.1:8080/a')).toEqual({ type: 'allow' })
    bridge.grantsFor(7).add('https://granted.example')
    expect(bridge.agentNavigationCheck('https://granted.example/x')).toEqual({ type: 'allow' })
    const denied = bridge.agentNavigationCheck('https://external.example/')
    expect(denied.type).toBe('block')
    expect(bridge.agentNavigationCheck('file:///etc/hosts').type).toBe('block')
    const notes = bridge.drainNavNotes(7)
    expect(notes).toHaveLength(2)
    expect(notes[0]).toContain('https://external.example/')
    // Drained.
    expect(bridge.drainNavNotes(7)).toEqual([])
  })

  it('allowOnceNav opens a same-origin window until finishNav or release', () => {
    const { bridge } = harness()
    bridge.acquireControl(7)
    bridge.allowOnceNav(7, 'https://external.example')
    // Same-origin hops are honored while the navigation is in flight…
    expect(bridge.agentNavigationCheck('https://external.example/redirect')).toEqual({
      type: 'allow',
    })
    // …but cross-origin redirects are still blocked.
    expect(bridge.agentNavigationCheck('https://other.example/').type).toBe('block')
    bridge.finishNav(7)
    expect(bridge.agentNavigationCheck('https://external.example/redirect').type).toBe('block')
    // A pending allowance never outlives the lock.
    bridge.allowOnceNav(7, 'https://external.example')
    bridge.releaseControl(7)
    bridge.acquireControl(8)
    expect(bridge.agentNavigationCheck('https://external.example/').type).toBe('block')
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
      state: vi.fn(() => ({ type: 'idle' }) as const),
      grantsFor: vi.fn(() => new Set<string>()),
      allowOnceNav: vi.fn(),
      finishNav: vi.fn(),
      endRun: vi.fn(),
      agentNavigationCheck: vi.fn(() => ({ type: 'allow' }) as const),
      drainNavNotes: vi.fn(() => []),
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
