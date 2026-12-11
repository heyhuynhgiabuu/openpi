import { describe, expect, it, vi } from 'vitest'
import type { SessionReadyPayload } from '../electron/pi/hostProtocol'
import type { SessionState } from '../electron/session/sessionHost'
import { replaceActiveSession, type SessionReplaceDeps } from '../electron/session/sessionReplace'

const A: SessionState = { cwd: '/a', sessionFile: '/sessions/a.jsonl', sessionId: 'a' }
const B: SessionState = { cwd: '/b', sessionFile: '/sessions/b.jsonl', sessionId: 'b' }

function ready(state: SessionState): SessionReadyPayload {
  return {
    cwd: state.cwd,
    sessionFile: state.sessionFile,
    sessionId: state.sessionId,
    sessionName: null,
    model: null,
    thinkingLevel: 'off',
  }
}

/** Mirrors sessionHost: suspend clears main's state, apply/restore set it. */
function createDeps(initial: SessionState) {
  let state: SessionState | null = initial
  const deps = {
    getSessionState: () => state,
    normalizeSessionReady: vi.fn((payload) => payload),
    applySessionValues: vi.fn((next) => {
      state = { cwd: next.cwd, sessionFile: next.sessionFile, sessionId: next.sessionId }
    }),
    suspendSessionValues: vi.fn(() => {
      state = null
    }),
    restoreSessionValues: vi.fn((previous: SessionState) => {
      state = previous
    }),
    refreshSessionIndex: vi.fn(async () => undefined),
  } satisfies SessionReplaceDeps
  return deps
}

interface Deferred {
  promise: Promise<SessionReadyPayload>
  resolve: (value: SessionReadyPayload) => void
}

function deferred(): Deferred {
  let resolve: Deferred['resolve'] = () => undefined
  const promise = new Promise<SessionReadyPayload>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('replaceActiveSession', () => {
  it('keeps a session opened while the request was pending, on failure or success', async () => {
    for (const outcome of ['fail', 'succeed'] as const) {
      const deps = createDeps(A)
      const result = replaceActiveSession(deps, A, async () => {
        // The user opens B before the request settles.
        deps.applySessionValues(ready(B))
        if (outcome === 'fail') throw new Error('reload failed')
        return ready(A)
      })
      if (outcome === 'fail') await expect(result).rejects.toThrow('reload failed')
      else await result
      expect(deps.restoreSessionValues).not.toHaveBeenCalled()
      expect(deps.applySessionValues).toHaveBeenCalledOnce()
      expect(deps.getSessionState()).toEqual(B)
    }
  })

  it('lets a newer replacement win over an older one that settles late', async () => {
    const deps = createDeps(A)
    const older = deferred()
    const newer = deferred()
    const first = replaceActiveSession(deps, A, () => older.promise)
    // The user opens B and reloads it while the first request is still pending.
    deps.restoreSessionValues(B)
    const second = replaceActiveSession(deps, B, () => newer.promise)
    older.resolve(ready(A))
    await first
    expect(deps.applySessionValues).not.toHaveBeenCalled()
    expect(deps.getSessionState()).toBeNull()
    newer.resolve(ready(B))
    await second
    expect(deps.applySessionValues).toHaveBeenCalledOnce()
    expect(deps.getSessionState()).toEqual(B)
  })

  it('rejects a malformed payload and keeps the previous session', async () => {
    const deps = createDeps(A)
    const malformed = { sessionFile: '/sessions/a.jsonl' }
    await expect(
      replaceActiveSession(deps, A, async () => {
        // SAFETY: deliberately malformed host payload (required fields missing); the parser must reject it.
        return malformed as unknown as SessionReadyPayload
      })
    ).rejects.toThrow()
    expect(deps.applySessionValues).not.toHaveBeenCalled()
    expect(deps.getSessionState()).toEqual(A)
  })
})
