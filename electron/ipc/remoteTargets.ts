import type { IpcMain } from 'electron'
import type {
  AddRemoteWorkspaceResult,
  RemoteTargetSummary,
  ScanSshHostKeyResult,
  TestSshTargetResult,
} from '../../src/lib/ipc'
import {
  acceptSshHostKeyRequestSchema,
  addRemoteWorkspaceRequestSchema,
  IPC,
  remoteTargetIdRequestSchema,
  saveRemoteTargetRequestSchema,
} from '../../src/lib/ipc'
import type { DurableMainHost } from '../session/durableMainHost'
import {
  acceptSshHostKeyOp,
  addRemoteWorkspaceOp,
  deleteRemoteTargetOp,
  forgetSshHostKeyOp,
  listRemoteTargetsOp,
  saveRemoteTargetOp,
  scanSshHostKeyOp,
  testSshTargetOp,
  type RemoteTargetOpsDeps,
} from '../session/remoteTargetService'
import type { RemoteTargetStore } from '../session/remoteTargetStore'

interface RemoteTargetsIpcDeps {
  ipcMain: IpcMain
  getRemoteTargetStore: () => RemoteTargetStore | null
  getDurableMainHost: () => DurableMainHost | null
  refreshSessionIndex: () => Promise<void>
}

export function registerRemoteTargetsIpc(deps: RemoteTargetsIpcDeps): void {
  const requireStore = (): RemoteTargetStore => {
    const store = deps.getRemoteTargetStore()
    if (!store) throw new Error('Remote target store is not initialized')
    return store
  }
  const opsDeps = (): RemoteTargetOpsDeps => ({
    store: requireStore(),
    evictRemoteTarget: (id) => deps.getDurableMainHost()?.evictRemoteTarget(id),
    refreshSessionIndex: deps.refreshSessionIndex,
  })

  deps.ipcMain.handle(IPC.LIST_REMOTE_TARGETS, (): Promise<RemoteTargetSummary[]> =>
    listRemoteTargetsOp(requireStore())
  )
  deps.ipcMain.handle(
    IPC.SAVE_REMOTE_TARGET,
    (_event, raw: unknown): Promise<RemoteTargetSummary> =>
      saveRemoteTargetOp(opsDeps(), saveRemoteTargetRequestSchema.parse(raw))
  )
  deps.ipcMain.handle(IPC.DELETE_REMOTE_TARGET, (_event, raw: unknown): Promise<boolean> =>
    deleteRemoteTargetOp(opsDeps(), remoteTargetIdRequestSchema.parse(raw).id)
  )
  deps.ipcMain.handle(
    IPC.SCAN_SSH_HOST_KEY,
    (_event, raw: unknown): Promise<ScanSshHostKeyResult> =>
      scanSshHostKeyOp(requireStore(), remoteTargetIdRequestSchema.parse(raw).id)
  )
  deps.ipcMain.handle(
    IPC.ACCEPT_SSH_HOST_KEY,
    (_event, raw: unknown): Promise<RemoteTargetSummary> => {
      const { id, lines } = acceptSshHostKeyRequestSchema.parse(raw)
      return acceptSshHostKeyOp(requireStore(), id, lines)
    }
  )
  deps.ipcMain.handle(
    IPC.FORGET_SSH_HOST_KEY,
    (_event, raw: unknown): Promise<RemoteTargetSummary> =>
      forgetSshHostKeyOp(opsDeps(), remoteTargetIdRequestSchema.parse(raw).id)
  )
  deps.ipcMain.handle(IPC.TEST_SSH_TARGET, (_event, raw: unknown): Promise<TestSshTargetResult> =>
    testSshTargetOp(requireStore(), remoteTargetIdRequestSchema.parse(raw).id)
  )
  deps.ipcMain.handle(
    IPC.ADD_REMOTE_WORKSPACE,
    (_event, raw: unknown): Promise<AddRemoteWorkspaceResult> => {
      const { targetId, remoteCwd } = addRemoteWorkspaceRequestSchema.parse(raw)
      return addRemoteWorkspaceOp(opsDeps(), targetId, remoteCwd)
    }
  )
}
