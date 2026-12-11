import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusResult } from '../src/lib/ipc'
import { IPC } from '../src/lib/ipc'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

const status = vi.hoisted(() => ({ calls: [] as Array<(value: unknown) => void> }))

vi.mock('../electron/git/gitDiffStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../electron/git/gitDiffStatus')>()),
  getGitStatus: vi.fn(
    () =>
      new Promise((resolve) => {
        status.calls.push(resolve)
      })
  ),
}))
vi.mock('../electron/git/gitInternal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../electron/git/gitInternal')>()),
  isExistingNonGitDir: () => false,
}))

const { startGitPoll, stopGitPoll } = await import('../electron/git/gitHost')
const { registerWorkspacesIpc } = await import('../electron/ipc/workspaces')
const { getGitStatus } = await import('../electron/git/gitDiffStatus')

// SAFETY: onChange only forwards the object; its shape is irrelevant to the poll guard.
const fakeStatus = (cwd: string) => ({ cwd }) as unknown as GitStatusResult

afterEach(() => {
  stopGitPoll()
  status.calls = []
  vi.useRealTimers()
})

describe('startGitPoll', () => {
  it('skips ticks while a status call is still in flight', async () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    startGitPoll('/ws', onChange)
    expect(status.calls).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(9000)
    expect(status.calls).toHaveLength(1)

    status.calls[0]?.(fakeStatus('/ws'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(status.calls).toHaveLength(2)
  })

  it('keeps polling after a status call rejects', async () => {
    vi.useFakeTimers()
    vi.mocked(getGitStatus).mockRejectedValueOnce(new Error('git failed'))
    const onChange = vi.fn()
    startGitPoll('/ws', onChange)
    await vi.advanceTimersByTimeAsync(3000)
    expect(status.calls).toHaveLength(1)
    status.calls[0]?.(fakeStatus('/ws'))
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('drops a result that arrives after the poll was stopped or restarted', async () => {
    const first = vi.fn()
    startGitPoll('/old', first)
    const second = vi.fn()
    startGitPoll('/new', second)

    status.calls[0]?.(fakeStatus('/old'))
    status.calls[1]?.(fakeStatus('/new'))
    await Promise.resolve()
    await Promise.resolve()

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith(fakeStatus('/new'))

    stopGitPoll()
    const third = vi.fn()
    startGitPoll('/third', third)
    stopGitPoll()
    status.calls[2]?.(fakeStatus('/third'))
    await Promise.resolve()
    expect(third).not.toHaveBeenCalled()
  })
})

describe('GET_WORKSPACE_SUMMARY for an SSH workspace', () => {
  it('returns a schema-valid summary instead of throwing', async () => {
    type Handler = (event: unknown, raw: unknown) => Promise<unknown>
    const handlers = new Map<string, Handler>()
    const key = formatRemoteWorkspaceKey('target-1', '/srv/app')
    registerWorkspacesIpc({
      // SAFETY: only `handle` is used during registration.
      ipcMain: {
        handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      } as unknown as Parameters<typeof registerWorkspacesIpc>[0]['ipcMain'],
      getCwd: () => key,
      getGitHost: vi.fn(),
      getSessionIndex: () => null,
      getCustomizationsHost: vi.fn(),
      getAgentDir: () => '/agent',
      confirmHighRiskMutation: vi.fn(),
    })

    const result = await handlers.get(IPC.GET_WORKSPACE_SUMMARY)?.({}, { cwd: key })

    expect(result).toMatchObject({ cwd: key, branch: null, lastModifiedAt: null })
    expect(result).toHaveProperty('displayName', expect.any(String))
  })
})
