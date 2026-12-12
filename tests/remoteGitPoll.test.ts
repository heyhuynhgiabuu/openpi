import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRemoteGitPoll } from '../electron/git/remoteGitPoll'
import type { GitStatusResult } from '../src/lib/ipc'

function status(branch: string, added = 0): GitStatusResult {
  return {
    branch,
    upstream: null,
    ahead: 0,
    behind: 0,
    isDetached: false,
    hasConflicts: false,
    operation: 'none',
    stashCount: 0,
    totalAdded: added,
    totalRemoved: 0,
    files: [],
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createRemoteGitPoll', () => {
  it('emits every poll, even an identical status', async () => {
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce(status('main'))
      .mockResolvedValueOnce(status('main'))
      .mockResolvedValueOnce(status('main', 3))
    const onChange = vi.fn()
    const poll = createRemoteGitPoll({ getStatus, onChange, intervalMs: 1000 })
    poll.start('key')

    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenLastCalledWith(status('main'))

    await vi.advanceTimersByTimeAsync(1000)
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(onChange).toHaveBeenLastCalledWith(status('main', 3))
    poll.stop()
  })

  it('does not overlap getStatus calls while one is in flight', async () => {
    const pending = deferred<GitStatusResult>()
    const getStatus = vi.fn().mockReturnValue(pending.promise)
    const poll = createRemoteGitPoll({ getStatus, onChange: vi.fn(), intervalMs: 1000 })
    poll.start('key')

    await vi.advanceTimersByTimeAsync(3000)
    expect(getStatus).toHaveBeenCalledTimes(1)
    pending.resolve(status('main'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(getStatus).toHaveBeenCalledTimes(2)
    poll.stop()
  })

  it('drops an in-flight result after stop()', async () => {
    const pending = deferred<GitStatusResult>()
    const getStatus = vi.fn().mockReturnValue(pending.promise)
    const onChange = vi.fn()
    const poll = createRemoteGitPoll({ getStatus, onChange, intervalMs: 1000 })
    poll.start('key')
    poll.stop()
    pending.resolve(status('main'))
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('starts the new key immediately and drops the old key result', async () => {
    const first = deferred<GitStatusResult>()
    const getStatus = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(status('feat'))
    const onChange = vi.fn()
    const poll = createRemoteGitPoll({ getStatus, onChange, intervalMs: 1000 })
    poll.start('old-key')
    poll.start('new-key')
    await vi.advanceTimersByTimeAsync(0)
    expect(getStatus).toHaveBeenLastCalledWith('new-key')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(status('feat'))
    first.resolve(status('main'))
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledTimes(1)
    poll.stop()
  })

  it('ignores null results and getStatus errors', async () => {
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('ssh down'))
      .mockResolvedValueOnce(status('main'))
    const onChange = vi.fn()
    const poll = createRemoteGitPoll({ getStatus, onChange, intervalMs: 1000 })
    poll.start('key')

    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(onChange).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(onChange).toHaveBeenCalledTimes(1)
    poll.stop()
  })
})
