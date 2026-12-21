import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { z } from 'zod'

const MUTEX_STALE_MS = 5_000
const MUTEX_POLL_MS = 25
const MUTEX_MAX_WAIT_MS = 5_000

const mutexInfoSchema = z.object({
  pid: z.number().int().positive(),
  createdAtMs: z.number().finite().nonnegative(),
  instanceId: z.string().min(1),
})

export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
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

/**
 * Best-effort OS process start fingerprint to detect recycled PIDs.
 * Returns `null` when unavailable (e.g. Windows or restricted sandbox),
 * so callers fail closed and fall back to PID liveness.
 */
export function getProcessStartTime(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      const rparen = stat.lastIndexOf(')')
      if (rparen === -1) return null
      const fields = stat.slice(rparen + 2).split(' ')
      const startTicks = fields[19]
      return startTicks && /^\d+$/.test(startTicks) ? `linux:${startTicks}` : null
    }
    if (process.platform === 'darwin') {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        timeout: 1_000,
        env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      return out.length > 0 ? `darwin:${out}` : null
    }
    return null
  } catch {
    return null
  }
}

export function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(buffer), 0, 0, ms)
}

function readMutexInfo(mutexPath: string): z.infer<typeof mutexInfoSchema> | null {
  try {
    const raw = fs.readFileSync(mutexPath, 'utf8')
    const parsed = mutexInfoSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function tryAcquireMutex(mutexPath: string, isPidAlive: (pid: number) => boolean): string | null {
  const instanceId = randomUUID()
  const payload = JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), instanceId })
  let fd: number | null = null
  try {
    fd = fs.openSync(mutexPath, 'wx', 0o600)
    fs.writeFileSync(fd, payload, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    return instanceId
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // Best-effort close on failed mutex creation.
      }
      try {
        fs.unlinkSync(mutexPath)
      } catch {
        // Best-effort cleanup of partially written mutex.
      }
    }
    if (errorCodeOf(error) !== 'EEXIST') throw error
    const existing = readMutexInfo(mutexPath)
    const staleByAge = (() => {
      if (existing) return Date.now() - existing.createdAtMs > MUTEX_STALE_MS
      try {
        return Date.now() - fs.statSync(mutexPath).mtimeMs > MUTEX_STALE_MS
      } catch {
        return false
      }
    })()
    if ((existing && !isPidAlive(existing.pid)) || staleByAge) {
      try {
        const recheck = readMutexInfo(mutexPath)
        if (existing ? recheck?.instanceId === existing.instanceId : !recheck) {
          fs.unlinkSync(mutexPath)
        }
      } catch (unlinkErr) {
        if (errorCodeOf(unlinkErr) !== 'ENOENT') throw unlinkErr
      }
    }
    return null
  }
}

function releaseMutex(mutexPath: string, instanceId: string): void {
  const onDisk = readMutexInfo(mutexPath)
  if (!onDisk || onDisk.instanceId !== instanceId) return
  try {
    fs.unlinkSync(mutexPath)
  } catch (error) {
    if (errorCodeOf(error) !== 'ENOENT') throw error
  }
}

export function withFileMutexSync<T>(
  mutexPath: string,
  fn: () => T,
  options?: { readonly timeoutMs?: number }
): T {
  const deadline = Date.now() + (options?.timeoutMs ?? MUTEX_MAX_WAIT_MS)
  let token = tryAcquireMutex(mutexPath, isProcessAlive)
  while (token === null) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out acquiring filesystem guard mutex at ${mutexPath}`)
    }
    sleepSync(MUTEX_POLL_MS)
    token = tryAcquireMutex(mutexPath, isProcessAlive)
  }
  try {
    return fn()
  } finally {
    releaseMutex(mutexPath, token)
  }
}

export function publishFileExclusive(filePath: string, data: Buffer): void {
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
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
        // Ignore close error while cleaning up temp file.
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
    fs.linkSync(tmpPath, filePath)
  } catch (error) {
    const code = errorCodeOf(error)
    if (code === 'EXDEV' || code === 'EPERM' || code === 'ENOSYS' || code === 'EINVAL') {
      const fallbackFd = fs.openSync(filePath, 'wx', 0o600)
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
          fs.unlinkSync(filePath)
        } catch {
          // Avoid leaving a partial file behind.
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

export function writeFileAtomicPrivate(filePath: string, data: Buffer): void {
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  const fd = fs.openSync(tmpPath, 'wx', 0o600)
  let closed = false
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
    fs.renameSync(tmpPath, filePath)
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

export async function withFileMutex<T>(
  mutexPath: string,
  fn: () => Promise<T>,
  options?: { readonly timeoutMs?: number }
): Promise<T> {
  const deadline = Date.now() + (options?.timeoutMs ?? MUTEX_MAX_WAIT_MS)
  let token = tryAcquireMutex(mutexPath, isProcessAlive)
  while (token === null) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out acquiring filesystem guard mutex at ${mutexPath}`)
    }
    await new Promise((resolve) => setTimeout(resolve, MUTEX_POLL_MS))
    token = tryAcquireMutex(mutexPath, isProcessAlive)
  }
  try {
    return await fn()
  } finally {
    releaseMutex(mutexPath, token)
  }
}
