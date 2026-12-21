import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

export const DAEMON_LOCK_FILENAME = 'daemon.lock'
const MAX_ACQUIRE_ATTEMPTS = 3

export const daemonLockInfoSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().min(1),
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

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

export function daemonLockPath(dataDir: string): string {
  return path.join(dataDir, DAEMON_LOCK_FILENAME)
}

/** `EPERM` means the process exists under another UID, so only `ESRCH` counts as dead. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCodeOf(error) !== 'ESRCH'
  }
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
  options?: { readonly isPidAlive?: (pid: number) => boolean }
): DaemonLockInspection {
  const lockPath = daemonLockPath(dataDir)
  if (!fs.existsSync(lockPath)) return { status: 'absent', lockPath }
  const info = readDaemonLock(dataDir)
  if (!info) return { status: 'stale', info: null, lockPath }
  const alive = (options?.isPidAlive ?? isProcessAlive)(info.pid)
  return alive ? { status: 'live', info, lockPath } : { status: 'stale', info, lockPath }
}

function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(buffer), 0, 0, ms)
}

function publishLockExclusive(lockPath: string, info: DaemonLockInfo): void {
  const tmpPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`
  const fd = fs.openSync(tmpPath, 'wx', 0o600)
  try {
    const data = Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8')
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } catch (error) {
    try {
      fs.closeSync(fd)
    } catch {
      // Ignore close error while cleaning up temp lock file.
    }
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Ignore unlink error if temp file was never materialized.
    }
    throw error
  }
  fs.closeSync(fd)
  try {
    fs.linkSync(tmpPath, lockPath)
  } catch (error) {
    const code = errorCodeOf(error)
    if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOSYS' || code === 'EINVAL') {
      const fallbackFd = fs.openSync(lockPath, 'wx', 0o600)
      try {
        fs.writeFileSync(fallbackFd, Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8'))
        fs.fsyncSync(fallbackFd)
      } finally {
        fs.closeSync(fallbackFd)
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
  try {
    const data = Buffer.from(`${JSON.stringify(info, null, 2)}\n`, 'utf8')
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fs.renameSync(tmpPath, lockPath)
  } catch (error) {
    try {
      fs.closeSync(fd)
    } catch {
      // Already closed or failed before rename.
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
 */
export function acquireDaemonLock(
  dataDir: string,
  meta: DaemonLockMeta,
  options?: { readonly isPidAlive?: (pid: number) => boolean }
): DaemonLockHandle {
  const checkAlive = options?.isPidAlive ?? isProcessAlive
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const lockPath = daemonLockPath(dataDir)
  let current: DaemonLockInfo = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    instanceId: randomUUID(),
    version: meta.version,
  }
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
      const existing = readDaemonLock(dataDir)
      if (!existing) {
        if (attempt < MAX_ACQUIRE_ATTEMPTS - 1) {
          sleepSync(25)
          continue
        }
        try {
          if (!readDaemonLock(dataDir)) fs.unlinkSync(lockPath)
        } catch (unlinkErr) {
          if (errorCodeOf(unlinkErr) !== 'ENOENT') throw unlinkErr
        }
        continue
      }
      if (checkAlive(existing.pid)) {
        throw new DaemonLockConflictError(existing, lockPath)
      }
      // Confirm the lock still belongs to the same dead instance before removing it.
      const recheck = readDaemonLock(dataDir)
      if (recheck && recheck.instanceId === existing.instanceId && !checkAlive(recheck.pid)) {
        try {
          fs.unlinkSync(lockPath)
        } catch (unlinkErr) {
          if (errorCodeOf(unlinkErr) !== 'ENOENT') throw unlinkErr
        }
      }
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
