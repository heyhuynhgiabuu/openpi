import { describe, expect, it, vi } from 'vitest'
import { createSidecarMessageHandler } from '../electron/pi/messages'

const makeDeps = () => {
  const notify = vi.fn()
  const sound = vi.fn()
  const sent: unknown[] = []
  const deps = {
    normalizeSessionReady: (p: never) => p,
    applySessionReady: () => undefined,
    refreshSessionIndex: async () => undefined,
    resolveActiveCwd: () => '/tmp/ws',
    showSystemNotification: notify,
    playSoundEffect: sound,
    getGitHost: async () => ({ getGitStatus: async () => ({ files: [] }) }),
    getMainWindow: () => ({ webContents: { send: (_c: string, p: unknown) => sent.push(p) } }),
    emitSessionError: () => undefined,
    emitOutputLine: () => undefined,
  }
  // SAFETY: the fake covers only the deps the session_event path touches;
  // unstubbed calls would throw TypeError, pinning coverage.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = createSidecarMessageHandler(deps as any)
  return { handler, notify, sound }
}

const settle = (extra: Record<string, unknown>) => ({
  type: 'session_event' as const,
  event: { type: 'agent_settled', aborted: false, ...extra },
})

describe('agent_settled foreground notification', () => {
  it('runFailure on the settle → notifyErrors "Agent failed" with the reason', () => {
    const { handler, notify, sound } = makeDeps()
    handler(settle({ runFailure: { reason: 'model_error', detail: '429 exhausted' } }))
    expect(notify).toHaveBeenCalledWith(
      'notifyErrors',
      'Agent failed',
      expect.stringContaining('429 exhausted')
    )
    expect(sound).toHaveBeenCalledWith('soundErrors')
  })

  it('runFailure reason is truncated in the notification body', () => {
    const { handler, notify } = makeDeps()
    handler(settle({ runFailure: { reason: 'x'.repeat(500) } }))
    const body = String(notify.mock.calls[0]?.[2])
    expect(body.length).toBeLessThan(200)
    expect(notify.mock.calls[0]?.[0]).toBe('notifyErrors')
  })

  it('aborted → "Agent stopped" under the status pref; clean → "Agent complete"', () => {
    const { handler, notify } = makeDeps()
    handler(settle({ aborted: true }))
    expect(notify).toHaveBeenCalledWith('notifyAgentStatus', 'Agent stopped', expect.any(String))
    handler(settle({}))
    expect(notify).toHaveBeenCalledWith('notifyAgentStatus', 'Agent complete', expect.any(String))
  })
})
