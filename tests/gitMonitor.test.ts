import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const gitHost = {
    stopGitPoll: vi.fn(),
    stopFileTreeWatch: vi.fn(),
    startGitPoll: vi.fn(),
    startFileTreeWatch: vi.fn(),
  }
  return {
    gitHost,
    hasGitHost: vi.fn(() => true),
    getGitHost: vi.fn(async () => gitHost),
    hasFffHost: vi.fn(() => false),
    getFffHost: vi.fn(async () => ({ destroyFff: vi.fn(), destroyFffIfDifferent: vi.fn() })),
    destroyLocalSearchHosts: vi.fn(),
  }
})

vi.mock('../electron/services/mainHosts', () => ({
  hasGitHost: mocks.hasGitHost,
  getGitHost: mocks.getGitHost,
  hasFffHost: mocks.hasFffHost,
  getFffHost: mocks.getFffHost,
  destroyLocalSearchHosts: mocks.destroyLocalSearchHosts,
}))

import { createRestartGitMonitoring } from '../electron/services/gitMonitor'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

function makeDeps() {
  const remoteGitPoll = { start: vi.fn(), stop: vi.fn() }
  const restart = createRestartGitMonitoring({
    getMainWindow: () => null,
    remoteGitPoll,
  })
  return { remoteGitPoll, restart }
}

describe('createRestartGitMonitoring', () => {
  it('remote key starts the remote poll and stops local polling', async () => {
    const { remoteGitPoll, restart } = makeDeps()
    const key = formatRemoteWorkspaceKey('host', '/srv/app')
    await restart(key)
    expect(remoteGitPoll.start).toHaveBeenCalledWith(key)
    expect(mocks.gitHost.stopGitPoll).toHaveBeenCalled()
    expect(mocks.gitHost.stopFileTreeWatch).toHaveBeenCalled()
    expect(mocks.destroyLocalSearchHosts).toHaveBeenCalled()
    expect(mocks.gitHost.startGitPoll).not.toHaveBeenCalled()
  })

  it('local path stops the remote poll and starts local polling', async () => {
    const { remoteGitPoll, restart } = makeDeps()
    await restart('/local/repo')
    expect(remoteGitPoll.stop).toHaveBeenCalled()
    expect(mocks.gitHost.startGitPoll).toHaveBeenCalledWith('/local/repo', expect.any(Function))
    expect(remoteGitPoll.start).not.toHaveBeenCalled()
  })

  it('a remote restart followed by a local restart leaves the poll stopped', async () => {
    const { remoteGitPoll, restart } = makeDeps()
    const key = formatRemoteWorkspaceKey('host', '/srv/app')
    void restart(key)
    void restart('/local/repo')
    await Promise.resolve()
    await Promise.resolve()
    const lastStart = remoteGitPoll.start.mock.invocationCallOrder.at(-1) ?? 0
    const lastStop = remoteGitPoll.stop.mock.invocationCallOrder.at(-1) ?? 0
    expect(lastStop).toBeGreaterThan(lastStart)
  })
})
