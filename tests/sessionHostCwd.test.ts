import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { SessionReady } from '../src/lib/ipc'

const { startSessionMock } = vi.hoisted(() => ({ startSessionMock: vi.fn() }))

vi.mock('electron', () => ({}))
vi.mock('../electron/services/notificationHost', () => ({ emitSessionError: vi.fn() }))
vi.mock('../electron/git/worktree', () => ({ removeWorktree: vi.fn() }))

import {
  applySessionValues,
  clearSessionState,
  setSessionHostDurableHost,
  setSessionHostSessionIndex,
  startSession,
} from '../electron/session/sessionHost'
import { threadCwdRegistry } from '../electron/session/threadCwd'

describe('session host cwd lifecycle', () => {
  beforeEach(() => {
    startSessionMock.mockReset()
    clearSessionState()
    threadCwdRegistry.clearActive()
    setSessionHostSessionIndex(null)
    // SAFETY: startSession only invokes durableMainHost.startSession in this test.
    setSessionHostDurableHost({ startSession: startSessionMock } as unknown as DurableMainHost)
  })

  it('clears the privileged active cwd while a replacement is pending', async () => {
    applySessionValues({
      cwd: '/old-workspace',
      sessionFile: 'durable://1',
      sessionId: 'durable-1',
      sessionName: null,
      model: null,
      thinkingLevel: 'off',
      runtime: 'durable',
    })
    let resolveRequest: ((value: SessionReady) => void) | undefined
    startSessionMock.mockReturnValue(
      new Promise<SessionReady>((resolve) => {
        resolveRequest = resolve
      })
    )

    const replacement = startSession('/new-workspace')
    expect(threadCwdRegistry.resolveSafe()).toBeNull()

    if (!resolveRequest) throw new Error('Expected pending durable startSession call')
    resolveRequest({
      cwd: '/new-workspace',
      sessionFile: 'durable://2',
      sessionId: 'durable-2',
      sessionName: null,
      model: null,
      thinkingLevel: 'off',
      runtime: 'durable',
    })
    await replacement
    expect(threadCwdRegistry.resolveSafe()).toBe('/new-workspace')
  })
})
