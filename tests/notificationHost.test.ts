import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  shouldThrow: false,
  showCount: 0,
}))

vi.mock('electron', () => {
  class MockNotification {
    static isSupported = () => true
    on(event: string, listener: (...args: unknown[]) => void) {
      state.listeners.set(event, listener)
      return this
    }
    show() {
      state.showCount += 1
      if (state.shouldThrow) throw new Error('UNNotification requires signed app')
    }
  }
  return {
    Notification: MockNotification,
    shell: { beep: vi.fn() },
  }
})

import type { BrowserWindow } from 'electron'
import { emitChanged, setAgentReviewWindow } from '../electron/services/agentReviewStore'
import {
  emitSessionError,
  setMainWindow,
  setSessionIndex,
  showSystemNotification,
} from '../electron/services/notificationHost'

describe('showSystemNotification (Electron 42+ UNNotification safety)', () => {
  afterEach(() => {
    state.listeners.clear()
    state.shouldThrow = false
    state.showCount = 0
    setMainWindow(null)
    setSessionIndex(null)
    vi.restoreAllMocks()
  })

  it('attaches a failed listener and logs unsigned delivery failures safely', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setSessionIndex({ getPref: () => 'true' })

    showSystemNotification('notifyErrors', 'OpenPi error', 'something failed')

    expect(state.showCount).toBe(1)
    const onFailed = state.listeners.get('failed')
    expect(onFailed).toBeTypeOf('function')
    onFailed?.({}, 'app is not code signed')
    expect(warn).toHaveBeenCalledWith(
      '[openpi:notification] delivery failed:',
      'app is not code signed'
    )
  })

  it('catches synchronous show() throws without crashing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    state.shouldThrow = true
    setSessionIndex({ getPref: () => 'true' })

    expect(() => showSystemNotification('notifyErrors', 'OpenPi error', 'boom')).not.toThrow()
    expect(warn).toHaveBeenCalledWith('[openpi:notification] show threw:', expect.any(Error))
  })

  it('never touches a destroyed window that is still bound (macOS close before rebind)', () => {
    setSessionIndex({ getPref: () => 'true' })
    // SAFETY: notificationHost and agentReviewStore only use isDestroyed/isFocused/webContents.
    const destroyed = {
      isDestroyed: () => true,
      isFocused: () => {
        throw new Error('Object has been destroyed')
      },
      get webContents() {
        throw new Error('Object has been destroyed')
      },
    } as unknown as BrowserWindow
    setMainWindow(destroyed)
    setAgentReviewWindow(destroyed)

    expect(() => emitSessionError('boom')).not.toThrow()
    expect(() => emitChanged('/ws', null)).not.toThrow()
    expect(state.showCount).toBe(1)
    setAgentReviewWindow(null)
  })
})
