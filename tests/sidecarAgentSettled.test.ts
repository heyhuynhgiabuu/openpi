import { describe, expect, it, vi } from 'vitest'
import { NOTHING_TO_COMPACT } from '../electron/pi/durable/compaction'
import { createSidecarMessageHandler } from '../electron/pi/messages'

type Deps = Parameters<typeof createSidecarMessageHandler>[0]

const makeDeps = () => {
  const notify = vi.fn()
  const sound = vi.fn()
  const sent: unknown[] = []
  const deps: Deps = {
    normalizeSessionReady: (p) => p,
    applySessionReady: () => undefined,
    refreshSessionIndex: async () => undefined,
    resolveActiveCwd: () => '/tmp/ws',
    showSystemNotification: notify,
    playSoundEffect: sound,
    getGitHost: async () => ({ getGitStatus: async () => ({ files: [] }) }) as never,
    getMainWindow: () =>
      // SAFETY: only webContents.send is used on the session_event path.
      ({ webContents: { send: (_c: string, p: unknown) => sent.push(p) } }) as never,
    emitSessionError: () => undefined,
    emitOutputLine: () => undefined,
  }
  const handler = createSidecarMessageHandler(deps)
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

describe('one failure alert per run', () => {
  const run = (events: Record<string, unknown>[], handler: (m: never) => void) => {
    for (const event of events) handler({ type: 'session_event', event } as never)
  }

  it('extension_error then agent_settled.runFailure → exactly one error notification', () => {
    const { handler, notify } = makeDeps()
    run(
      [
        { type: 'agent_start' },
        { type: 'extension_error', error: 'faulted: crash' },
        {
          type: 'agent_settled',
          aborted: false,
          runFailure: { reason: 'faulted', detail: 'crash' },
        },
      ],
      handler as never
    )
    const errors = notify.mock.calls.filter((c) => c[0] === 'notifyErrors')
    expect(errors).toHaveLength(1)
    expect(errors[0]?.[2]).toContain('faulted: crash')
  })

  it('failed auto_retry_end then agent_settled.runFailure → exactly one alert', () => {
    const { handler, notify } = makeDeps()
    run(
      [
        { type: 'agent_start' },
        { type: 'auto_retry_end', success: false, finalError: '429 exhausted' },
        {
          type: 'agent_settled',
          aborted: false,
          runFailure: { reason: 'model_error', detail: '429 exhausted' },
        },
      ],
      handler as never
    )
    // The retry alert itself went out under the errors pref (not
    // notifyAgentStatus) — a status-pref-off user still hears the failure.
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0]?.[0]).toBe('notifyErrors')
  })

  it('a new run resets the flag — a second failed run alerts again', () => {
    const { handler, notify } = makeDeps()
    run(
      [
        { type: 'agent_start' },
        { type: 'extension_error', error: 'first' },
        { type: 'agent_settled', aborted: false, runFailure: { reason: 'faulted' } },
        { type: 'agent_start' },
        {
          type: 'agent_settled',
          aborted: false,
          runFailure: { reason: 'model_error', detail: 'x' },
        },
      ],
      handler as never
    )
    const errors = notify.mock.calls.filter((c) => c[0] === 'notifyErrors')
    expect(errors).toHaveLength(2)
    expect(errors[1]?.[1]).toBe('Agent failed')
  })

  it('extension_error body prefers the wire `error` field over `message`', () => {
    const { handler, notify } = makeDeps()
    handler({
      type: 'session_event',
      event: { type: 'extension_error', error: 'boom detail' },
    } as never)
    expect(notify.mock.calls[0]?.[2]).toBe('boom detail')
  })

  it('a nothing-to-compact compaction_end is not an error alert; a real failure is', () => {
    const { handler, notify } = makeDeps()
    const compactionEnd = (errorMessage: string) => ({
      type: 'session_event' as const,
      event: {
        type: 'compaction_end',
        reason: 'manual',
        aborted: false,
        willRetry: false,
        errorMessage,
      },
    })
    handler(compactionEnd(NOTHING_TO_COMPACT))
    expect(notify).not.toHaveBeenCalled()
    handler(compactionEnd('context overflow'))
    expect(notify).toHaveBeenCalledWith('notifyErrors', 'OpenPi error', 'context overflow')
  })
})
