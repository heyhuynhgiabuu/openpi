import type { IpcMain } from 'electron'
import type { OutputLine } from '../../src/lib/ipc'
import { getAgentDir } from '../services/shellEnv'
import { registerSessionArchiveIpc } from '../session/archiveIpc'
import * as sessionHost from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import { threadCwdRegistry } from '../session/threadCwd'

interface ArchiveIpcRegistrationDeps {
  ipcMain: IpcMain
  getSessionIndex: () => SessionIndexStore | null
  emitNotificationsChanged?: () => Promise<void> | void
  emitOutputLine: (line: OutputLine) => void
}

/** Archive/delete IPC assembly; handler logic stays in session/archiveIpc.ts. */
export function registerArchiveIpc(deps: ArchiveIpcRegistrationDeps): void {
  registerSessionArchiveIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getSessionIndex: deps.getSessionIndex,
    getDurableMainHost: sessionHost.getDurableMainHost,
    emitNotificationsChanged: deps.emitNotificationsChanged,
    getActiveSessionFile: () => sessionHost.getSessionState()?.sessionFile ?? null,
    getActiveCwd: () => threadCwdRegistry.resolveSafe(),
    startSession: sessionHost.startSession,
    fallbackToDeferredWorkspace: async (cwd: string) => {
      sessionHost.suspendSessionValues()
      sessionHost.clearSessionState()
      await sessionHost.showDeferredWorkspace(cwd)
    },
    refreshSessionIndex: sessionHost.refreshSessionIndex,
    emitOutputLine: deps.emitOutputLine,
  })
}
