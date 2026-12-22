import type { OpenPiAPI } from '../../../electron/preload'
import {
  addRemoteWorkspaceResultSchema,
  remoteTargetSummarySchema,
  scanSshHostKeyResultSchema,
  testSshTargetResultSchema,
  type AcceptSshHostKeyRequest,
  type AddRemoteWorkspaceRequest,
  type SaveRemoteTargetRequest,
} from '../ipc'
import { z } from 'zod'
import type { WebTabState } from './webOpenPiState'

const listSchema = z.array(remoteTargetSummarySchema)
const boolSchema = z.boolean()

export function createWebRemoteTargetMethods(state: WebTabState) {
  return {
    listRemoteTargets: () => state.client.rpc('remoteTargets.list', {}, listSchema),
    saveRemoteTarget: (input: SaveRemoteTargetRequest) =>
      state.client.rpc('remoteTargets.save', { ...input }, remoteTargetSummarySchema),
    deleteRemoteTarget: (id: string) =>
      state.client.rpc('remoteTargets.delete', { id }, boolSchema),
    scanSshHostKey: (id: string) =>
      state.client.rpc('remoteTargets.scanHostKey', { id }, scanSshHostKeyResultSchema),
    acceptSshHostKey: (input: AcceptSshHostKeyRequest) =>
      state.client.rpc('remoteTargets.acceptHostKey', { ...input }, remoteTargetSummarySchema),
    forgetSshHostKey: (id: string) =>
      state.client.rpc('remoteTargets.forgetHostKey', { id }, remoteTargetSummarySchema),
    testSshTarget: (id: string) =>
      state.client.rpc('remoteTargets.test', { id }, testSshTargetResultSchema),
    addRemoteWorkspace: (input: AddRemoteWorkspaceRequest) =>
      state.client.rpc('remoteTargets.addWorkspace', { ...input }, addRemoteWorkspaceResultSchema),
  } satisfies Partial<OpenPiAPI>
}
