import type { BrowserWindow } from 'electron'
import type { GitStatusResult } from '../../src/lib/ipc'
import { IPC } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { getFffHost, getGitHost, hasFffHost, hasGitHost } from './mainHosts'

export interface GitMonitorDeps {
  getMainWindow: () => BrowserWindow | null
  remoteGitPoll: { start(workspaceKey: string): void; stop(): void }
}

export function createRestartGitMonitoring(deps: GitMonitorDeps): (cwd: string) => Promise<void> {
  return async (cwd: string): Promise<void> => {
    if (isRemoteWorkspaceKey(cwd)) {
      // Synchronous, before any await: a local restart issued right after this one must not
      // run its remoteGitPoll.stop() before the poll was ever started.
      deps.remoteGitPoll.start(cwd)
      if (hasGitHost()) {
        const git = await getGitHost()
        git.stopGitPoll()
        git.stopFileTreeWatch()
      }
      if (hasFffHost()) void getFffHost().then((host) => host.destroyFff())
      return
    }
    deps.remoteGitPoll.stop()
    if (hasFffHost()) void getFffHost().then((host) => host.destroyFffIfDifferent(cwd))
    const git = await getGitHost()
    git.startGitPoll(cwd, (status: GitStatusResult) => {
      deps.getMainWindow()?.webContents.send(IPC.GIT_STATUS_CHANGED, status)
    })
    git.startFileTreeWatch(cwd, () => {
      deps.getMainWindow()?.webContents.send(IPC.FILE_TREE_CHANGED)
    })
  }
}
