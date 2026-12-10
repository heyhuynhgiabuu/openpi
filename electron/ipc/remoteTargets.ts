import fs from 'node:fs'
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
  addRemoteWorkspaceResultSchema,
  IPC,
  remoteTargetIdRequestSchema,
  remoteTargetSummarySchema,
  saveRemoteTargetRequestSchema,
  scanSshHostKeyResultSchema,
  testSshTargetResultSchema,
} from '../../src/lib/ipc'
import { displayNameForWorkspaceLocation } from '../../src/lib/workspaceLocation'
import {
  acceptHostKey,
  detectPlatform,
  forgetHostKey,
  HostKeyChangedError,
  HostKeyUnknownError,
  scanHostKey,
} from '../pi/durable/remoteEnvManager'
import type { DurableMainHost } from '../session/durableMainHost'
import {
  toSshTargetConfig,
  type RemoteTargetRecord,
  type RemoteTargetStore,
} from '../session/remoteTargetStore'

interface RemoteTargetsIpcDeps {
  ipcMain: IpcMain
  getRemoteTargetStore: () => RemoteTargetStore | null
  getDurableMainHost: () => DurableMainHost | null
  refreshSessionIndex: () => Promise<void>
}

function isHostKeyTrusted(knownHostsFile: string, hostKeyAlias: string): boolean {
  try {
    if (!fs.existsSync(knownHostsFile)) return false
    const content = fs.readFileSync(knownHostsFile, 'utf-8')
    const prefix = `${hostKeyAlias} `
    return content.split('\n').some((line) => line.trimStart().startsWith(prefix))
  } catch {
    return false
  }
}

function toSummary(record: RemoteTargetRecord, knownHostsFile: string): RemoteTargetSummary {
  return remoteTargetSummarySchema.parse({
    ...record,
    hostKeyTrusted: isHostKeyTrusted(knownHostsFile, record.hostKeyAlias),
  })
}

function validateRemoteCwd(raw: string, detectedHome: string | null): string {
  const trimmed = raw.trim()
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new Error('Remote folder path contains invalid characters.')
  }
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    if (!detectedHome) {
      throw new Error(
        'Test the SSH connection first so OpenPi can resolve ~, or enter an absolute path.'
      )
    }
    const base = detectedHome.replace(/\/+$/, '') || '/'
    return trimmed === '~' ? base : `${base}/${trimmed.slice(2)}`
  }
  if (!trimmed.startsWith('/')) {
    throw new Error('Remote folder path must be an absolute POSIX path (starting with /) or ~.')
  }
  return trimmed
}

export function registerRemoteTargetsIpc(deps: RemoteTargetsIpcDeps): void {
  const requireStore = (): RemoteTargetStore => {
    const store = deps.getRemoteTargetStore()
    if (!store) throw new Error('Remote target store is not initialized')
    return store
  }

  deps.ipcMain.handle(IPC.LIST_REMOTE_TARGETS, async (): Promise<RemoteTargetSummary[]> => {
    const store = requireStore()
    const targets = await store.listTargets()
    return targets.map((t) => toSummary(t, store.knownHostsFile))
  })

  deps.ipcMain.handle(
    IPC.SAVE_REMOTE_TARGET,
    async (_event, raw: unknown): Promise<RemoteTargetSummary> => {
      const store = requireStore()
      const input = saveRemoteTargetRequestSchema.parse(raw)
      const previous = input.id ? await store.getTarget(input.id) : null
      const saved = await store.saveTarget(input)
      deps.getDurableMainHost()?.evictRemoteTarget(saved.id)
      const endpointChanged =
        previous !== null &&
        (previous.host !== saved.host ||
          previous.port !== saved.port ||
          previous.configFile !== saved.configFile)
      if (endpointChanged) {
        await forgetHostKey(toSshTargetConfig(saved, store.knownHostsFile)).catch(() => undefined)
      }
      return toSummary(saved, store.knownHostsFile)
    }
  )

  deps.ipcMain.handle(IPC.DELETE_REMOTE_TARGET, async (_event, raw: unknown): Promise<boolean> => {
    const store = requireStore()
    const { id } = remoteTargetIdRequestSchema.parse(raw)
    const target = await store.getTarget(id)
    if (target) {
      deps.getDurableMainHost()?.evictRemoteTarget(id)
      await forgetHostKey(toSshTargetConfig(target, store.knownHostsFile)).catch(() => undefined)
    }
    return store.deleteTarget(id)
  })

  deps.ipcMain.handle(
    IPC.SCAN_SSH_HOST_KEY,
    async (_event, raw: unknown): Promise<ScanSshHostKeyResult> => {
      const store = requireStore()
      const { id } = remoteTargetIdRequestSchema.parse(raw)
      const target = await store.getTarget(id)
      if (!target) throw new Error('SSH target not found')
      const config = toSshTargetConfig(target, store.knownHostsFile)
      const scanned = await scanHostKey(config)
      return scanSshHostKeyResultSchema.parse({
        targetId: target.id,
        host: target.host,
        hostKeyAlias: target.hostKeyAlias,
        lines: scanned.lines,
        fingerprints: scanned.fingerprints,
        alreadyTrusted: isHostKeyTrusted(store.knownHostsFile, target.hostKeyAlias),
      })
    }
  )

  deps.ipcMain.handle(
    IPC.ACCEPT_SSH_HOST_KEY,
    async (_event, raw: unknown): Promise<RemoteTargetSummary> => {
      const store = requireStore()
      const { id, lines } = acceptSshHostKeyRequestSchema.parse(raw)
      const target = await store.getTarget(id)
      if (!target) throw new Error('SSH target not found')
      await acceptHostKey(toSshTargetConfig(target, store.knownHostsFile), lines)
      return toSummary(target, store.knownHostsFile)
    }
  )

  deps.ipcMain.handle(
    IPC.FORGET_SSH_HOST_KEY,
    async (_event, raw: unknown): Promise<RemoteTargetSummary> => {
      const store = requireStore()
      const { id } = remoteTargetIdRequestSchema.parse(raw)
      const target = await store.getTarget(id)
      if (!target) throw new Error('SSH target not found')
      deps.getDurableMainHost()?.evictRemoteTarget(id)
      await forgetHostKey(toSshTargetConfig(target, store.knownHostsFile))
      return toSummary(target, store.knownHostsFile)
    }
  )

  deps.ipcMain.handle(
    IPC.TEST_SSH_TARGET,
    async (_event, raw: unknown): Promise<TestSshTargetResult> => {
      const store = requireStore()
      const { id } = remoteTargetIdRequestSchema.parse(raw)
      const target = await store.getTarget(id)
      if (!target) throw new Error('SSH target not found')
      if (!isHostKeyTrusted(store.knownHostsFile, target.hostKeyAlias)) {
        return testSshTargetResultSchema.parse({
          ok: false,
          hostKeyStatus: 'unknown',
          error: 'Host key is not yet trusted. Scan and verify the SHA-256 fingerprint first.',
        })
      }
      try {
        const detected = await detectPlatform(toSshTargetConfig(target, store.knownHostsFile))
        await store.updateDetectedPlatform(target.id, detected)
        return testSshTargetResultSchema.parse({
          ok: true,
          platform: detected,
          hostKeyStatus: 'trusted',
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const hostKeyStatus =
          err instanceof HostKeyChangedError
            ? 'changed'
            : err instanceof HostKeyUnknownError
              ? 'unknown'
              : undefined
        return testSshTargetResultSchema.parse({ ok: false, error: message, hostKeyStatus })
      }
    }
  )

  deps.ipcMain.handle(
    IPC.ADD_REMOTE_WORKSPACE,
    async (_event, raw: unknown): Promise<AddRemoteWorkspaceResult> => {
      const store = requireStore()
      const { targetId, remoteCwd } = addRemoteWorkspaceRequestSchema.parse(raw)
      const target = await store.getTarget(targetId)
      if (!target) throw new Error('SSH target not found')
      if (!isHostKeyTrusted(store.knownHostsFile, target.hostKeyAlias)) {
        throw new Error('Scan and trust the SSH host key before opening a remote workspace.')
      }
      const normalizedCwd = validateRemoteCwd(remoteCwd, target.detectedPlatform?.home ?? null)
      const workspaceKey = await store.upsertRemoteWorkspace(target.id, normalizedCwd)
      await deps.refreshSessionIndex()
      return addRemoteWorkspaceResultSchema.parse({
        workspaceKey,
        displayName: displayNameForWorkspaceLocation(workspaceKey),
      })
    }
  )
}
