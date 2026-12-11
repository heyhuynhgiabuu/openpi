import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionReady } from '../src/lib/ipc'
import { IPC } from '../src/lib/ipc'

vi.mock('electron', () => ({}))
vi.mock('../electron/services/notificationHost', () => ({ emitSessionError: vi.fn() }))
vi.mock('../electron/git/worktree', () => ({ removeWorktree: vi.fn() }))

import type { DurableMainHost } from '../electron/session/durableMainHost'
import {
  applySessionValues,
  clearSessionState,
  getSessionState,
  resolveActiveCwd,
  restoreSessionValues,
  sessionStartSettled,
  setSessionHostDurableHost,
  showDeferredWorkspace,
  startSession,
  suspendSessionValues,
} from '../electron/session/sessionHost'
import {
  patchSessionReadyFromEvent,
  resendSessionReady,
  resetSessionWindowForTests,
  sendSessionReady,
  setSessionHostMainWindow,
} from '../electron/session/sessionWindow'

/** Mirrors the wiring: only a live session is re-sent. */
const resendActiveSessionReady = () => resendSessionReady(getSessionState()?.cwd ?? null)

const send = vi.fn()

function ready(overrides: Partial<SessionReady> = {}): SessionReady {
  return {
    cwd: '/ws',
    sessionFile: 'durable://1',
    sessionId: 'durable-1',
    sessionName: 'First',
    model: null,
    thinkingLevel: 'off',
    runtime: 'durable',
    ...overrides,
  }
}

function lastSentReady(): SessionReady | undefined {
  const calls = send.mock.calls.filter((call) => call[0] === IPC.SESSION_READY)
  return calls.at(-1)?.[1]
}

beforeEach(() => {
  send.mockReset()
  clearSessionState()
  // SAFETY: sessionWindow only calls isDestroyed() and webContents.send().
  setSessionHostMainWindow({
    isDestroyed: () => false,
    webContents: { send },
  } as unknown as BrowserWindow)
})

afterEach(() => resetSessionWindowForTests())

describe('sessionWindow re-hydration cache', () => {
  it('re-sends only when the remembered payload matches the active cwd', () => {
    expect(resendSessionReady('/ws')).toBe(false)
    sendSessionReady(ready())
    send.mockReset()

    expect(resendSessionReady('/other')).toBe(false)
    expect(resendSessionReady(null)).toBe(false)
    expect(resendSessionReady('/ws')).toBe(true)
    expect(lastSentReady()).toMatchObject({ cwd: '/ws', sessionName: 'First' })
  })

  it('tracks mid-session model, thinking, and name changes', () => {
    sendSessionReady(ready())
    const model = { id: 'm2', name: 'M2', provider: 'p', reasoning: true, contextWindow: 1000 }
    patchSessionReadyFromEvent({ type: 'model_changed', model })
    patchSessionReadyFromEvent({ type: 'thinking_changed', level: 'high' })
    patchSessionReadyFromEvent({ type: 'session_info_changed', name: 'Renamed' })
    patchSessionReadyFromEvent({ type: 'model_changed', model: { bogus: true } })

    resendSessionReady('/ws')
    expect(lastSentReady()).toMatchObject({ model, thinkingLevel: 'high', sessionName: 'Renamed' })
  })
})

describe('sessionHost state seen by renderer hydration', () => {
  it('re-sends a live session through suspend and restore', () => {
    applySessionValues(ready())
    expect(resendActiveSessionReady()).toBe(true)

    const state = { cwd: '/ws', sessionFile: 'durable://1', sessionId: 'durable-1' }
    suspendSessionValues()
    expect(resendActiveSessionReady()).toBe(false)

    restoreSessionValues(state)
    send.mockReset()
    expect(resendActiveSessionReady()).toBe(true)
    expect(lastSentReady()).toMatchObject({ sessionId: 'durable-1' })
  })

  it('does not re-send a session from another workspace or a cleared one', () => {
    applySessionValues(ready({ cwd: '/old' }))
    clearSessionState()
    expect(resendActiveSessionReady()).toBe(false)
  })

  it('reports a session start as in flight until it settles', async () => {
    let finish: ((value: SessionReady) => void) | undefined
    const startSessionMock = vi.fn(
      () =>
        new Promise<SessionReady>((resolve) => {
          finish = resolve
        })
    )
    // SAFETY: startSession only calls durableMainHost.startSession here (no session index).
    setSessionHostDurableHost({ startSession: startSessionMock } as unknown as DurableMainHost)

    const pending = startSession('/ws')
    const settled = sessionStartSettled()
    expect(settled).not.toBeNull()
    await vi.waitFor(() => expect(startSessionMock).toHaveBeenCalled())
    finish?.(ready())
    await pending.catch(() => undefined)
    await expect(settled).resolves.toBe(true)
    await Promise.resolve()
    expect(sessionStartSettled()).toBeNull()
  })

  it('reports a failed session start as settled false', async () => {
    // SAFETY: startSession only calls durableMainHost.startSession here (no session index).
    setSessionHostDurableHost({
      startSession: vi.fn(async () => {
        throw new Error('boom')
      }),
    } as unknown as DurableMainHost)
    const pending = startSession('/ws')
    const settled = sessionStartSettled()
    await expect(pending).rejects.toThrow('boom')
    await expect(settled).resolves.toBe(false)
  })

  it('resolves the active cwd to a deferred workspace when no session is live (localfile://)', async () => {
    clearSessionState()
    setSessionHostDurableHost(null)
    await showDeferredWorkspace('/deferred')
    expect(resolveActiveCwd()).toBe('/deferred')
    applySessionValues(ready({ cwd: '/live' }))
    expect(resolveActiveCwd()).toBe('/live')
  })
})
