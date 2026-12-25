import { afterEach, describe, expect, it, vi } from 'vitest'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import { resetRuntimeCapabilities } from '../src/lib/daemon/runtimeCapabilities'
import { createWebGitRefresher } from '../src/lib/daemon/webGitRefresh'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'
import type { GitStatusResult, SessionReady } from '../src/lib/ipc'

const makeStatus = (ahead: number): GitStatusResult => ({
  branch: 'main',
  upstream: null,
  ahead,
  behind: 0,
  isDetached: false,
  hasConflicts: false,
  operation: 'none',
  stashCount: 0,
  totalAdded: 0,
  totalRemoved: 0,
  files: [],
})

const READY: SessionReady = {
  runtime: 'durable',
  sessionId: 'd-1',
  sessionFile: 'durable://1',
  cwd: '/repo',
  rootCwd: '/repo',
  model: null,
  thinkingLevel: 'off',
  sessionName: 'S',
}

afterEach(() => {
  resetRuntimeCapabilities()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createWebGitRefresher', () => {
  it('drops stale in-flight poll when SSE updates status, emits revert, and stops on unsub/dispose', async () => {
    vi.useFakeTimers()
    const pending: Array<(status: GitStatusResult) => void> = []
    const rpc = vi.fn(
      (_m: string, _p?: Record<string, unknown>, schema?: { parse: (v: unknown) => unknown }) =>
        new Promise((resolve) => {
          pending.push((s) => resolve(schema ? schema.parse(s) : s))
        })
    )
    const client: DaemonClient = {
      baseUrl: 'http://127.0.0.1:8788',
      pair: vi.fn(async () => ({ deviceToken: 't', deviceName: 'W' })),
      health: vi.fn(async () => ({ ok: true })),
      capabilities: vi.fn(async () => ({ controlEnabled: true, hasActiveSession: false })),
      rpc: rpc as DaemonClient['rpc'],
      openEventsStream: vi.fn(() => vi.fn()),
      openGlobalEvents: vi.fn(() => vi.fn()),
      openConversationEvents: vi.fn(() => vi.fn()),
      openFileSession: vi.fn(async () => 1800),
      closeFileSession: vi.fn(async () => undefined),
      ...STUB_DAEMON_TICKET_METHODS,
    }
    const state = createWebTabState(client)
    state.setActiveSession(READY)
    const refresher = createWebGitRefresher(state)
    const seen: number[] = []
    const unsub = refresher.subscribeStatus((s) => seen.push(s.ahead))

    // Start poll, then deliver SSE ahead=2 before poll resolves with stale ahead=0 -> drop stale.
    refresher.notifyMounted()
    expect(rpc).toHaveBeenCalledTimes(1)
    state.handleGlobalFrame({
      event: 'git_status_changed',
      data: { cwd: '/repo', status: makeStatus(2) },
    })
    pending.shift()?.(makeStatus(0))
    await Promise.resolve()
    await Promise.resolve()
    expect(seen).toEqual([2])

    // Subsequent poll returning ahead=0 (external revert) MUST emit.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(rpc).toHaveBeenCalledTimes(2)
    pending.shift()?.(makeStatus(0))
    await Promise.resolve()
    await Promise.resolve()
    expect(seen).toEqual([2, 0])

    // Unsubscribing stops polling even though notifyMounted was previously called.
    unsub()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(rpc).toHaveBeenCalledTimes(2)

    // Re-subscribe, dispose, and verify post-dispose calls are no-ops.
    refresher.subscribeStatus((s) => seen.push(s.ahead))
    state.dispose()
    refresher.notifyMounted()
    refresher.subscribeStatus((s) => seen.push(s.ahead))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
