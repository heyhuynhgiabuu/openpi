import fs from 'node:fs'
import type {
  AddRemoteWorkspaceResult,
  RemoteTargetSummary,
  ScanSshHostKeyResult,
  TestSshTargetResult,
} from '../../src/lib/ipc'
import {
  addRemoteWorkspaceResultSchema,
  remoteTargetSummarySchema,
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
import {
  toSshTargetConfig,
  type RemoteTargetRecord,
  type RemoteTargetStore,
  type SaveRemoteTargetInput,
} from './remoteTargetStore'

export const SSH_TEST_TIMEOUT_MS = 75_000

export interface RemoteTargetOpsDeps {
  readonly store: RemoteTargetStore
  readonly evictRemoteTarget: (id: string) => void
  readonly refreshSessionIndex: () => Promise<void>
}

export function isHostKeyTrusted(knownHostsFile: string, hostKeyAlias: string): boolean {
  let fd: number | undefined
  try {
    const linkStat = fs.lstatSync(knownHostsFile, { bigint: true })
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) return false
    const flags =
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
    fd = fs.openSync(knownHostsFile, flags)
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) return false
    const content = fs.readFileSync(fd, 'utf-8')
    return content.split(/\r?\n/).some((rawLine) => {
      const trimmed = rawLine.trim()
      if (!trimmed || trimmed.startsWith('#')) return false
      const parts = trimmed.split(/\s+/)
      return parts.length >= 3 && parts[0] === hostKeyAlias
    })
  } catch {
    return false
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close errors on read-only fd.
      }
    }
  }
}

export function toRemoteTargetSummary(
  record: RemoteTargetRecord,
  knownHostsFile: string
): RemoteTargetSummary {
  return remoteTargetSummarySchema.parse({
    ...record,
    hostKeyTrusted: isHostKeyTrusted(knownHostsFile, record.hostKeyAlias),
  })
}

export function validateRemoteCwd(raw: string, detectedHome: string | null): string {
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

export async function listRemoteTargetsOp(
  store: RemoteTargetStore
): Promise<RemoteTargetSummary[]> {
  const targets = await store.listTargets()
  return targets.map((t) => toRemoteTargetSummary(t, store.knownHostsFile))
}

export async function saveRemoteTargetOp(
  deps: RemoteTargetOpsDeps,
  input: SaveRemoteTargetInput,
  options?: { failClosedForgetHostKey?: boolean }
): Promise<RemoteTargetSummary> {
  const previous = input.id ? await deps.store.getTarget(input.id) : null
  const nextHost = input.host.trim()
  const nextPort = input.port ?? null
  const nextConfig = input.configFile?.trim() || null
  const endpointChanged =
    previous !== null &&
    (previous.host !== nextHost || previous.port !== nextPort || previous.configFile !== nextConfig)
  if (endpointChanged && options?.failClosedForgetHostKey && previous !== null) {
    deps.evictRemoteTarget(previous.id)
    // Forget the old pin BEFORE committing the new endpoint so failures never leave a stale pin.
    await forgetHostKey(toSshTargetConfig(previous, deps.store.knownHostsFile))
  }
  const saved = await deps.store.saveTarget(input)
  deps.evictRemoteTarget(saved.id)
  if (endpointChanged && !options?.failClosedForgetHostKey) {
    await forgetHostKey(toSshTargetConfig(saved, deps.store.knownHostsFile)).catch(() => undefined)
  }
  return toRemoteTargetSummary(saved, deps.store.knownHostsFile)
}

export async function deleteRemoteTargetOp(
  deps: RemoteTargetOpsDeps,
  id: string
): Promise<boolean> {
  const target = await deps.store.getTarget(id)
  if (target) {
    deps.evictRemoteTarget(id)
    await forgetHostKey(toSshTargetConfig(target, deps.store.knownHostsFile)).catch(() => undefined)
  }
  return deps.store.deleteTarget(id)
}

export async function scanSshHostKeyOp(
  store: RemoteTargetStore,
  id: string
): Promise<ScanSshHostKeyResult> {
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

export async function acceptSshHostKeyOp(
  store: RemoteTargetStore,
  id: string,
  lines: readonly string[]
): Promise<RemoteTargetSummary> {
  const target = await store.getTarget(id)
  if (!target) throw new Error('SSH target not found')
  await acceptHostKey(toSshTargetConfig(target, store.knownHostsFile), [...lines])
  return toRemoteTargetSummary(target, store.knownHostsFile)
}

export async function forgetSshHostKeyOp(
  deps: RemoteTargetOpsDeps,
  id: string
): Promise<RemoteTargetSummary> {
  const target = await deps.store.getTarget(id)
  if (!target) throw new Error('SSH target not found')
  deps.evictRemoteTarget(id)
  await forgetHostKey(toSshTargetConfig(target, deps.store.knownHostsFile))
  return toRemoteTargetSummary(target, deps.store.knownHostsFile)
}

export async function testSshTargetOp(
  store: RemoteTargetStore,
  id: string,
  timeoutMs = SSH_TEST_TIMEOUT_MS
): Promise<TestSshTargetResult> {
  const target = await store.getTarget(id)
  if (!target) throw new Error('SSH target not found')
  if (!isHostKeyTrusted(store.knownHostsFile, target.hostKeyAlias)) {
    return testSshTargetResultSchema.parse({
      ok: false,
      hostKeyStatus: 'unknown',
      error: 'Host key is not yet trusted. Scan and verify the SHA-256 fingerprint first.',
    })
  }
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const detected = await detectPlatform(toSshTargetConfig(target, store.knownHostsFile), signal)
    await store.updateDetectedPlatform(target.id, detected)
    return testSshTargetResultSchema.parse({
      ok: true,
      platform: detected,
      hostKeyStatus: 'trusted',
    })
  } catch (err) {
    // pi-env rejects aborted probes with SshError (name === 'Error'), not AbortError/TimeoutError.
    const timedOut =
      signal.aborted ||
      (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
    const message = timedOut
      ? 'SSH connection check timed out.'
      : err instanceof Error
        ? err.message
        : String(err)
    const hostKeyStatus =
      err instanceof HostKeyChangedError
        ? 'changed'
        : err instanceof HostKeyUnknownError
          ? 'unknown'
          : undefined
    return testSshTargetResultSchema.parse({ ok: false, error: message, hostKeyStatus })
  }
}

export async function addRemoteWorkspaceOp(
  deps: RemoteTargetOpsDeps,
  targetId: string,
  remoteCwd: string
): Promise<AddRemoteWorkspaceResult> {
  const target = await deps.store.getTarget(targetId)
  if (!target) throw new Error('SSH target not found')
  if (!isHostKeyTrusted(deps.store.knownHostsFile, target.hostKeyAlias)) {
    throw new Error('Scan and trust the SSH host key before opening a remote workspace.')
  }
  const normalizedCwd = validateRemoteCwd(remoteCwd, target.detectedPlatform?.home ?? null)
  const workspaceKey = await deps.store.upsertRemoteWorkspace(target.id, normalizedCwd)
  await deps.refreshSessionIndex()
  return addRemoteWorkspaceResultSchema.parse({
    workspaceKey,
    displayName: displayNameForWorkspaceLocation(workspaceKey),
  })
}
