/**
 * activityIpc.ts — Agent inbox IPC. SESSION_ACTIVITY_SNAPSHOT returns the
 * main-process tracker's current per-conversation entries; updates arrive as
 * SESSION_ACTIVITY_UPDATE pushes. Registered under createAuthorizedIpcMain.
 */
import type { IpcMain } from 'electron'
import { activitySnapshotSchema, IPC } from '../../src/lib/ipc'
import type { DurableMainHost } from './durableMainTypes'

interface ActivityIpcDeps {
  ipcMain: IpcMain
  getDurableMainHost: () => DurableMainHost | null | undefined
}

export function registerActivityIpc(deps: ActivityIpcDeps): void {
  deps.ipcMain.handle(IPC.SESSION_ACTIVITY_SNAPSHOT, async () => {
    const snapshot = deps.getDurableMainHost()?.activitySnapshot() ?? []
    return activitySnapshotSchema.parse(snapshot)
  })
  deps.ipcMain.handle(IPC.SESSION_ACTIVITY_MARK_ALL_VIEWED, async () => {
    deps.getDurableMainHost()?.markAllActivityViewed()
  })
}
