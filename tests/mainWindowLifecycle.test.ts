import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  class MockNotification {
    static isSupported = () => true
    on() {
      return this
    }
    show() {}
  }
  return { Notification: MockNotification, shell: { beep: vi.fn() } }
})

import {
  attachMainWindowLifecycle,
  hydrateRenderer,
  type MainWindowLifecycleDeps,
} from '../electron/services/mainWindowLifecycle'
import { emitChanged } from '../electron/services/agentReviewStore'
import { emitSessionError, setSessionIndex } from '../electron/services/notificationHost'
import { resetSessionWindowForTests, sendToMainWindow } from '../electron/session/sessionWindow'
import { IPC } from '../src/lib/ipc'

const RENDERER_URL = 'http://127.0.0.1:5173/'

interface FakeWindow {
  win: BrowserWindow
  window: EventEmitter
  webContents: EventEmitter & { id: number; send: ReturnType<typeof vi.fn> }
  destroy(): void
}

function fakeWindow(id: number): FakeWindow {
  let destroyed = false
  const webContents = Object.assign(new EventEmitter(), { id, send: vi.fn() })
  const window = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => destroyed,
    isFocused: () => {
      if (destroyed) throw new Error('Object has been destroyed')
      return false
    },
  })
  return {
    // SAFETY: the lifecycle and bound services only use on/isDestroyed/isFocused/webContents.
    win: window as unknown as BrowserWindow,
    window,
    webContents,
    destroy: () => {
      destroyed = true
    },
  }
}

function makeDeps(): MainWindowLifecycleDeps & { current: { win: BrowserWindow | null } } {
  const current: { win: BrowserWindow | null } = { win: null }
  return {
    current,
    onCurrentWindowChanged: vi.fn((win: BrowserWindow | null) => {
      current.win = win
    }),
    getCurrentWindow: () => current.win,
    isRendererDocumentUrl: (url: string) => url.startsWith(RENDERER_URL),
    releaseRenderer: vi.fn(),
    onRendererLoaded: vi.fn(),
  }
}

function navigate(
  fw: FakeWindow,
  details: Partial<{ url: string; isMainFrame: boolean; isSameDocument: boolean }>
) {
  fw.webContents.emit('did-start-navigation', {
    url: RENDERER_URL,
    isMainFrame: true,
    isSameDocument: false,
    ...details,
  })
}

afterEach(() => {
  resetSessionWindowForTests()
  setSessionIndex(null)
})

describe('main window lifecycle: macOS reopen', () => {
  it('binds services to a reopened window and survives the old one being destroyed', () => {
    const deps = makeDeps()
    const first = fakeWindow(1)
    attachMainWindowLifecycle(first.win, deps)
    sendToMainWindow(IPC.SESSION_INDEX_UPDATED)
    expect(first.webContents.send).toHaveBeenCalledWith(IPC.SESSION_INDEX_UPDATED)

    first.destroy()
    first.window.emit('closed')
    expect(deps.current.win).toBeNull()
    // Nothing may touch the destroyed window (isFocused would throw).
    expect(() => emitSessionError('boom')).not.toThrow()
    expect(() => emitChanged('/ws', null)).not.toThrow()

    const second = fakeWindow(2)
    attachMainWindowLifecycle(second.win, deps)
    sendToMainWindow(IPC.SESSION_INDEX_UPDATED)
    emitSessionError('again')
    emitChanged('/ws', null)

    expect(deps.current.win).toBe(second.win)
    const channels = second.webContents.send.mock.calls.map((call) => call[0])
    expect(channels).toEqual([
      IPC.SESSION_INDEX_UPDATED,
      IPC.SESSION_ERROR,
      IPC.AGENT_REVIEW_CHANGED,
    ])
    expect(first.webContents.send).toHaveBeenCalledTimes(1)
  })

  it('ignores a late closed event from an older window', () => {
    const deps = makeDeps()
    const first = fakeWindow(1)
    attachMainWindowLifecycle(first.win, deps)
    const second = fakeWindow(2)
    attachMainWindowLifecycle(second.win, deps)

    first.window.emit('closed')

    expect(deps.current.win).toBe(second.win)
    expect(deps.releaseRenderer).toHaveBeenCalledWith(1)
    sendToMainWindow(IPC.SESSION_INDEX_UPDATED)
    expect(second.webContents.send).toHaveBeenCalledWith(IPC.SESSION_INDEX_UPDATED)
  })
})

describe('main window lifecycle: renderer resources', () => {
  it('releases on renderer reload, crash, and close, but not in-page or external navigation', () => {
    const deps = makeDeps()
    const fw = fakeWindow(42)
    attachMainWindowLifecycle(fw.win, deps)

    navigate(fw, { isSameDocument: true })
    navigate(fw, { isMainFrame: false })
    navigate(fw, { url: 'https://evil.example/' })
    expect(deps.releaseRenderer).not.toHaveBeenCalled()

    navigate(fw, {})
    fw.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    fw.window.emit('closed')

    expect(deps.releaseRenderer).toHaveBeenCalledTimes(3)
    expect(deps.releaseRenderer).toHaveBeenNthCalledWith(1, 42)
  })

  it('hydrates on every load, not only the first', () => {
    const deps = makeDeps()
    const fw = fakeWindow(42)
    attachMainWindowLifecycle(fw.win, deps)

    fw.webContents.emit('did-finish-load')
    fw.webContents.emit('did-finish-load')

    expect(deps.onRendererLoaded).toHaveBeenCalledTimes(2)
  })
})

describe('hydrateRenderer', () => {
  function hydrateDeps(
    resend: boolean,
    lastWorkspace: string | null,
    starts: Array<Promise<boolean>> = []
  ) {
    return {
      warmup: vi.fn(),
      setPtySender: vi.fn(),
      resendArtifacts: vi.fn(),
      resendActiveSessionReady: vi.fn(() => resend),
      sessionStartSettled: vi.fn(() => starts.shift() ?? null),
      getLastWorkspace: vi.fn(async () => lastWorkspace),
      showDeferredWorkspace: vi.fn(),
      refreshSessionIndex: vi.fn(async () => undefined),
    }
  }

  it('re-sends the active session instead of restoring a workspace', async () => {
    const fw = fakeWindow(1)
    const deps = hydrateDeps(true, '/last')
    hydrateRenderer(fw.win, deps)
    await Promise.resolve()

    expect(deps.setPtySender).toHaveBeenCalledWith(fw.win)
    expect(fw.webContents.send).toHaveBeenCalledWith(IPC.SESSION_INDEX_UPDATED)
    expect(deps.resendArtifacts).toHaveBeenCalledOnce()
    expect(deps.getLastWorkspace).not.toHaveBeenCalled()
    expect(deps.showDeferredWorkspace).not.toHaveBeenCalled()
  })

  it('re-sends artifacts even when there is no session to re-send', () => {
    const deps = hydrateDeps(false, null)
    hydrateRenderer(fakeWindow(1).win, deps)
    expect(deps.resendArtifacts).toHaveBeenCalledOnce()
  })

  it('leaves a successful in-flight session start to send its own SESSION_READY', async () => {
    const deps = hydrateDeps(false, '/last', [Promise.resolve(true)])
    hydrateRenderer(fakeWindow(1).win, deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deps.resendActiveSessionReady).toHaveBeenCalledTimes(1)
    expect(deps.getLastWorkspace).not.toHaveBeenCalled()
    expect(deps.showDeferredWorkspace).not.toHaveBeenCalled()
  })

  it('hydrates again after an in-flight session start fails', async () => {
    const deps = hydrateDeps(false, '/last', [Promise.resolve(false)])
    hydrateRenderer(fakeWindow(1).win, deps)
    await vi.waitFor(() => expect(deps.showDeferredWorkspace).toHaveBeenCalledWith('/last'))
    expect(deps.resendActiveSessionReady).toHaveBeenCalledTimes(2)
  })

  it('waits on a newer start when the in-flight one was superseded', async () => {
    let failNewer: ((ok: boolean) => void) | undefined
    const newer = new Promise<boolean>((resolve) => {
      failNewer = resolve
    })
    // First call: superseded start. Second (re-check): the newer start. Third: none.
    const deps = hydrateDeps(false, '/last', [Promise.resolve(true), newer, newer])
    hydrateRenderer(fakeWindow(1).win, deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deps.showDeferredWorkspace).not.toHaveBeenCalled()

    failNewer?.(false)
    await vi.waitFor(() => expect(deps.showDeferredWorkspace).toHaveBeenCalledWith('/last'))
  })

  it('does not hydrate a window destroyed while the start was in flight', async () => {
    const fw = fakeWindow(1)
    const deps = hydrateDeps(false, '/last', [Promise.resolve(false)])
    hydrateRenderer(fw.win, deps)
    fw.destroy()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deps.getLastWorkspace).not.toHaveBeenCalled()
  })

  it('restores the last workspace when no session is active', async () => {
    const deps = hydrateDeps(false, '/last')
    hydrateRenderer(fakeWindow(1).win, deps)
    await vi.waitFor(() => expect(deps.showDeferredWorkspace).toHaveBeenCalledWith('/last'))
  })

  it('refreshes the session index when there is nothing to restore', async () => {
    const deps = hydrateDeps(false, null)
    hydrateRenderer(fakeWindow(1).win, deps)
    await vi.waitFor(() => expect(deps.refreshSessionIndex).toHaveBeenCalled())
  })
})
