import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

import {
  errorCodeOf,
  getProcessStartTime,
  isProcessAlive,
  sleepSync,
  withFileMutexSync,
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
})

export type DaemonLockInfo = z.infer<typeof daemonLockInfoSchema>

export interface DaemonLockMeta {
  readonly version: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
}

export interface DaemonLockPatch {
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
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
      `Another OpenPi daemon (PID ${existing.pid}) is already using ${path.dirname(lockPath)} (${lockPath})`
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

function publishLockExclusive(lockPath: string, info: DaemonLockInfo): void {
  const tmpPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`
  const data = Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8')
  const fd = fs.openSync(tmpPath, 'wx', 0o600)
  let closed = false
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
  } catch (error) {
    if (!closed) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close error while cleaning up temp lock file.
      }
    }
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Ignore unlink error if temp file was never materialized.
    }
    throw error
  }
  try {
    fs.linkSync(tmpPath, lockPath)
  } catch (error) {
    const code = errorCodeOf(error)
    if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOSYS' || code === 'EINVAL') {
      const fallbackFd = fs.openSync(lockPath, 'wx', 0o600)
      let fallbackClosed = false
      try {
        fs.writeFileSync(fallbackFd, data)
        fs.fsyncSync(fallbackFd)
        fs.closeSync(fallbackFd)
        fallbackClosed = true
      } catch (writeErr) {
        if (!fallbackClosed) {
          try {
            fs.closeSync(fallbackFd)
          } catch {
            // Best-effort close on fallback write failure.
          }
        }
        try {
          fs.unlinkSync(lockPath)
        } catch {
          // Avoid leaving a partial lockfile behind.
        }
        throw writeErr
      }
    } else {
      throw error
    }
  } finally {
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Ignore temp cleanup failure.
    }
  }
}

function writeFileAtomic(lockPath: string, info: DaemonLockInfo): void {
  const tmpPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`
  const fd = fs.openSync(tmpPath, 'w', 0o600)
  let closed = false
  try {
    const data = Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8')
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
    fs.renameSync(tmpPath, lockPath)
  } catch (error) {
    if (!closed) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close error on failed atomic write.
      }
    }
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort temp cleanup.
    }
    throw error
  }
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

  let acquired = false
  for (let attempt = 0; attempt <= MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
    try {
      publishLockExclusive(lockPath, current)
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
          publishLockExclusive(lockPath, current)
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
      writeFileAtomic(lockPath, next)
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
