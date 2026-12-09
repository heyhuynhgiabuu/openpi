import { ipcRenderer } from 'electron'
import type {
  AcceptSshHostKeyRequest,
  AddRemoteWorkspaceRequest,
  AddRemoteWorkspaceResult,
  RemoteTargetSummary,
  SaveRemoteTargetRequest,
  ScanSshHostKeyResult,
  TestSshTargetResult,
} from '../../src/lib/ipc'
import { IPC } from '../../src/lib/ipc'

export const remoteTargetsApi = {
  listRemoteTargets: (): Promise<RemoteTargetSummary[]> =>
    ipcRenderer.invoke(IPC.LIST_REMOTE_TARGETS),

  saveRemoteTarget: (input: SaveRemoteTargetRequest): Promise<RemoteTargetSummary> =>
    ipcRenderer.invoke(IPC.SAVE_REMOTE_TARGET, input),

  deleteRemoteTarget: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.DELETE_REMOTE_TARGET, { id }),

  scanSshHostKey: (id: string): Promise<ScanSshHostKeyResult> =>
    ipcRenderer.invoke(IPC.SCAN_SSH_HOST_KEY, { id }),

  acceptSshHostKey: (input: AcceptSshHostKeyRequest): Promise<RemoteTargetSummary> =>
    ipcRenderer.invoke(IPC.ACCEPT_SSH_HOST_KEY, input),

  forgetSshHostKey: (id: string): Promise<RemoteTargetSummary> =>
    ipcRenderer.invoke(IPC.FORGET_SSH_HOST_KEY, { id }),

  testSshTarget: (id: string): Promise<TestSshTargetResult> =>
    ipcRenderer.invoke(IPC.TEST_SSH_TARGET, { id }),

  addRemoteWorkspace: (input: AddRemoteWorkspaceRequest): Promise<AddRemoteWorkspaceResult> =>
    ipcRenderer.invoke(IPC.ADD_REMOTE_WORKSPACE, input),
}
