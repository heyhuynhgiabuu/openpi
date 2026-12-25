import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

import {
  errorCodeOf,
  getProcessStartTime,
  isProcessAlive,
  publishFileExclusive,
  sleepSync,
  withFileMutexSync,
  writeFileAtomicPrivate,
} from './lockGuard'

export { isProcessAlive }

export const DAEMON_LOCK_FILENAME = 'daemon.lock'
const MAX_ACQUIRE_ATTEMPTS = 3

export const daemonLockInfoSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().min(1),
  processStartTime: z.string().min(1).optional(),
  instanceId: z.string().min(1),
  version: z.string().min(1),
  host: z.string().optional(),
  port: z.number().int().nonnegative().optional(),
  socketPath: z.string().optional(),
  localPort: z.number().int().nonnegative().optional(),
  localSocketPath: z.string().optional(),
  state: z.enum(['starting', 'running', 'stopping']).optional(),
  controlSocketPath: z.string().optional(),
})

export type DaemonLockInfo = z.infer<typeof daemonLockInfoSchema>

export interface DaemonLockMeta {
  readonly version: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly localPort?: number
  readonly localSocketPath?: string
  readonly state?: 'starting' | 'running' | 'stopping'
  readonly controlSocketPath?: string
}

export interface DaemonLockPatch {
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly localPort?: number
  readonly localSocketPath?: string
  readonly state?: 'starting' | 'running' | 'stopping'
  readonly controlSocketPath?: string
}

export interface DaemonLockHandle {
  readonly lockPath: string
  readonly info: DaemonLockInfo
  update(patch: DaemonLockPatch): DaemonLockInfo
  release(): void
}

export type DaemonLockInspection =
  | { readonly status: 'absent'; readonly lockPath: string }
  | { readonly status: 'live'; readonly info: DaemonLockInfo; readonly lockPath: string }
  | { readonly status: 'stale'; readonly info: DaemonLockInfo | null; readonly lockPath: string }

export class DaemonLockConflictError extends Error {
  readonly existing: DaemonLockInfo
  readonly lockPath: string

  constructor(existing: DaemonLockInfo, lockPath: string) {
    super(
      `Another Coca daemon (PID ${existing.pid}) is already using ${path.dirname(lockPath)} (${lockPath})`
    )
    this.name = 'DaemonLockConflictError'
    this.existing = existing
    this.lockPath = lockPath
  }
}

export interface DaemonLockCheckOptions {
  readonly isPidAlive?: (pid: number) => boolean
  readonly getProcessStartTime?: (pid: number) => string | null
}

function isLockOwnerAlive(info: DaemonLockInfo, options?: DaemonLockCheckOptions): boolean {
  const checkAlive = options?.isPidAlive ?? isProcessAlive
  if (!checkAlive(info.pid)) return false
  if (!info.processStartTime) return true
  const readStart = options?.getProcessStartTime ?? getProcessStartTime
  const liveStart = readStart(info.pid)
  if (liveStart === null) return true
  return liveStart === info.processStartTime
}

export function daemonLockPath(dataDir: string): string {
  return path.join(dataDir, DAEMON_LOCK_FILENAME)
}

export function readDaemonLock(dataDir: string): DaemonLockInfo | null {
  try {
    const raw = fs.readFileSync(daemonLockPath(dataDir), 'utf8')
    const parsed = daemonLockInfoSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function inspectDaemonLock(
  dataDir: string,
  options?: DaemonLockCheckOptions
): DaemonLockInspection {
  const lockPath = daemonLockPath(dataDir)
  if (!fs.existsSync(lockPath)) return { status: 'absent', lockPath }
  const info = readDaemonLock(dataDir)
  if (!info) return { status: 'stale', info: null, lockPath }
  return isLockOwnerAlive(info, options)
    ? { status: 'live', info, lockPath }
    : { status: 'stale', info, lockPath }
}

function encodeLockInfo(info: DaemonLockInfo): Buffer {
  return Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8')
}

/**
 * Acquire an exclusive single-writer `daemon.lock` for `dataDir`.
 * Refuses to steal a lock belonging to a live process (including `EPERM`).
 * Serializes stale/corrupt reclamation via `${lockPath}.recover` so two racing
 * contenders cannot unlink each other's newly published lockfile.
 */
export function acquireDaemonLock(
  dataDir: string,
  meta: DaemonLockMeta,
  options?: DaemonLockCheckOptions
): DaemonLockHandle {
  const readStart = options?.getProcessStartTime ?? getProcessStartTime
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const lockPath = daemonLockPath(dataDir)
  const recoverMutexPath = `${lockPath}.recover`
  const ownStartTime = readStart(process.pid)
  let current: DaemonLockInfo = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    instanceId: randomUUID(),
    version: meta.version,
  }
  if (ownStartTime !== null) current.processStartTime = ownStartTime
  if (meta.host !== undefined) current.host = meta.host
  if (meta.port !== undefined) current.port = meta.port
  if (meta.socketPath !== undefined) current.socketPath = meta.socketPath
  if (meta.localPort !== undefined) current.localPort = meta.localPort
  if (meta.localSocketPath !== undefined) current.localSocketPath = meta.localSocketPath
  if (meta.state !== undefined) current.state = meta.state
  if (meta.controlSocketPath !== undefined) current.controlSocketPath = meta.controlSocketPath

  let acquired = false
  for (let attempt = 0; attempt <= MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
    try {
      publishFileExclusive(lockPath, encodeLockInfo(current))
      acquired = true
      break
    } catch (error) {
      if (errorCodeOf(error) !== 'EEXIST') throw error
      acquired = withFileMutexSync(recoverMutexPath, () => {
        let existing = readDaemonLock(dataDir)
        if (!existing && fs.existsSync(lockPath)) {
          sleepSync(25)
          existing = readDaemonLock(dataDir)
        }
        if (existing && isLockOwnerAlive(existing, options)) {
          throw new DaemonLockConflictError(existing, lockPath)
        }
        try {
          fs.unlinkSync(lockPath)
        } catch (unlinkErr) {
          if (errorCodeOf(unlinkErr) !== 'ENOENT') throw unlinkErr
        }
        try {
          publishFileExclusive(lockPath, encodeLockInfo(current))
          return true
        } catch (pubErr) {
          if (errorCodeOf(pubErr) === 'EEXIST') return false
          throw pubErr
        }
      })
      if (acquired) break
    }
  }
  if (!acquired) {
    throw new Error(`Failed to acquire daemon lock at ${lockPath}`)
  }

  let released = false
  return {
    lockPath,
    get info(): DaemonLockInfo {
      return { ...current }
    },
    update(patch: DaemonLockPatch): DaemonLockInfo {
      if (released) throw new Error('Cannot update a released daemon lock')
      const next: DaemonLockInfo = { ...current }
      if (patch.host !== undefined) next.host = patch.host
      if (patch.port !== undefined) next.port = patch.port
      if (patch.socketPath !== undefined) next.socketPath = patch.socketPath
      if (patch.localPort !== undefined) next.localPort = patch.localPort
      if (patch.localSocketPath !== undefined) next.localSocketPath = patch.localSocketPath
      if (patch.state !== undefined) next.state = patch.state
      if (patch.controlSocketPath !== undefined) next.controlSocketPath = patch.controlSocketPath
      writeFileAtomicPrivate(lockPath, encodeLockInfo(next))
      current = next
      return { ...current }
    },
    release(): void {
      if (released) return
      released = true
      const onDisk = readDaemonLock(dataDir)
      if (!onDisk || onDisk.instanceId !== current.instanceId) return
      try {
        fs.unlinkSync(lockPath)
      } catch (error) {
        if (errorCodeOf(error) !== 'ENOENT') throw error
      }
    },
  }
}
