import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { errorCodeOf } from './lockGuard'
export { isStdioAttachedToLogFile } from './logFdCheck'

export const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024
export const DEFAULT_LOG_MAX_BACKUPS = 3
const COPY_CHUNK_BYTES = 64 * 1024

export interface LogRotationOptions {
  readonly maxBytes?: number
  readonly maxBackups?: number
  readonly platform?: NodeJS.Platform
  readonly uid?: number
}

function assertRegularOwner(
  stat: fs.BigIntStats,
  label: string,
  platform: NodeJS.Platform,
  uid?: number
): void {
  if (!stat.isFile()) throw new Error(`${label} must be a regular file`)
  if (platform === 'win32') return
  const expectedUid = uid ?? process.getuid?.()
  if (expectedUid !== undefined && Number(stat.uid) !== expectedUid) {
    throw new Error(`${label} must be owned by the current user`)
  }
}

function assertBackupSlotSafe(slotPath: string): void {
  try {
    const stat = fs.lstatSync(slotPath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing to rotate over non-regular or symlink backup: ${slotPath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
}

function shiftBackupFiles(logPath: string, maxBackups: number, platform: NodeJS.Platform): void {
  if (maxBackups < 1) return
  for (let i = 1; i <= maxBackups; i += 1) {
    assertBackupSlotSafe(`${logPath}.${i}`)
  }
  const oldest = `${logPath}.${maxBackups}`
  try {
    fs.unlinkSync(oldest)
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  for (let i = maxBackups - 1; i >= 1; i -= 1) {
    const src = `${logPath}.${i}`
    const dst = `${logPath}.${i + 1}`
    try {
      fs.renameSync(src, dst)
      if (platform !== 'win32') fs.chmodSync(dst, 0o600)
    } catch (err) {
      if (errorCodeOf(err) !== 'ENOENT') throw err
    }
  }
}

function lstatRegularLog(
  logPath: string,
  platform: NodeJS.Platform,
  uid?: number
): fs.BigIntStats | null {
  let stat: fs.BigIntStats
  try {
    stat = fs.lstatSync(logPath, { bigint: true })
  } catch (err) {
    if (errorCodeOf(err) === 'ENOENT') return null
    throw err
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Refusing to rotate non-regular or symlink log file: ${logPath}`)
  }
  assertRegularOwner(stat, `Log file (${logPath})`, platform, uid)
  return stat
}

/** Rotates a stopped daemon's log (`log -> .1..3`, 0600) and recreates an empty 0600 log. */
export function rotateLogIfStopped(logPath: string, options: LogRotationOptions = {}): boolean {
  const maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES
  const maxBackups = options.maxBackups ?? DEFAULT_LOG_MAX_BACKUPS
  const platform = options.platform ?? process.platform
  const stat = lstatRegularLog(logPath, platform, options.uid)
  if (!stat || stat.size < BigInt(Math.max(1, maxBytes))) return false

  shiftBackupFiles(logPath, maxBackups, platform)
  if (maxBackups >= 1) {
    const firstBackup = `${logPath}.1`
    fs.renameSync(logPath, firstBackup)
    if (platform !== 'win32') fs.chmodSync(firstBackup, 0o600)
  } else {
    fs.unlinkSync(logPath)
  }
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW ?? 0)
  const fd = fs.openSync(logPath, flags, 0o600)
  try {
    if (platform !== 'win32') fs.fchmodSync(fd, 0o600)
  } finally {
    fs.closeSync(fd)
  }
  return true
}

function preserveTailAndTruncateSync(
  fd: number,
  copiedPos: number,
  maxTailBytes: number,
  logPath: string
): void {
  const endSize = Number(fs.fstatSync(fd, { bigint: true }).size)
  if (endSize < copiedPos) return
  const tailStart = endSize - copiedPos > maxTailBytes ? endSize - maxTailBytes : copiedPos
  const tailChunks: Buffer[] = []
  for (let pos = tailStart; pos < endSize;) {
    const chunkLen = Math.min(COPY_CHUNK_BYTES, endSize - pos)
    const buf = Buffer.allocUnsafe(chunkLen)
    const n = fs.readSync(fd, buf, 0, chunkLen, pos)
    if (n <= 0) break
    tailChunks.push(n === chunkLen ? buf : buf.subarray(0, n))
    pos += n
  }
  fs.ftruncateSync(fd, 0)
  let writePos = 0
  for (const chunk of tailChunks) {
    for (let off = 0; off < chunk.byteLength;) {
      const n = fs.writeSync(fd, chunk, off, chunk.byteLength - off, writePos + off)
      if (n <= 0) throw new Error(`Short write while restoring log tail: ${logPath}`)
      off += n
    }
    writePos += chunk.byteLength
  }
}

/** Async streaming `copytruncate` for a live daemon whose stdio FDs use `O_APPEND`. */
export async function copyTruncateLogIfOversized(
  logPath: string,
  options: LogRotationOptions = {}
): Promise<boolean> {
  const maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES
  const maxBackups = options.maxBackups ?? DEFAULT_LOG_MAX_BACKUPS
  const platform = options.platform ?? process.platform
  const linkStat = lstatRegularLog(logPath, platform, options.uid)
  if (!linkStat || linkStat.size < BigInt(Math.max(1, maxBytes))) return false

  const openFlags =
    fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const srcHandle = await fsPromises.open(logPath, openFlags)
  const tmpPath = path.join(
    path.dirname(logPath),
    `.${path.basename(logPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  )
  let tmpCreated = false
  try {
    const fdStat = await srcHandle.stat({ bigint: true })
    assertRegularOwner(fdStat, `Log file (${logPath})`, platform, options.uid)
    if (fdStat.dev !== linkStat.dev || fdStat.ino !== linkStat.ino) {
      throw new Error(`Log file changed while opening: ${logPath}`)
    }
    if (fdStat.size < BigInt(Math.max(1, maxBytes))) return false

    const totalBytes = Number(fdStat.size)
    let copiedPos = 0
    if (maxBackups >= 1) {
      const tmpFlags =
        fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW ?? 0)
      const tmpHandle = await fsPromises.open(tmpPath, tmpFlags, 0o600)
      tmpCreated = true
      try {
        if (platform !== 'win32') await tmpHandle.chmod(0o600)
        const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES)
        for (; copiedPos < totalBytes;) {
          const { bytesRead } = await srcHandle.read(
            buf,
            0,
            Math.min(COPY_CHUNK_BYTES, totalBytes - copiedPos),
            copiedPos
          )
          if (bytesRead <= 0) break
          for (let written = 0; written < bytesRead;) {
            const res = await tmpHandle.write(
              buf,
              written,
              bytesRead - written,
              copiedPos + written
            )
            if (res.bytesWritten <= 0) {
              throw new Error(`Short write while rotating log file: ${logPath}`)
            }
            written += res.bytesWritten
          }
          copiedPos += bytesRead
        }
      } finally {
        await tmpHandle.close().catch(() => undefined)
      }
      if (copiedPos < totalBytes) {
        fs.rmSync(tmpPath, { force: true })
        tmpCreated = false
        return false
      }
      shiftBackupFiles(logPath, maxBackups, platform)
      fs.renameSync(tmpPath, `${logPath}.1`)
      tmpCreated = false
    } else {
      copiedPos = totalBytes
    }
    preserveTailAndTruncateSync(srcHandle.fd, copiedPos, Math.max(1, maxBytes), logPath)
    return true
  } catch (err) {
    if (tmpCreated) fs.rmSync(tmpPath, { force: true })
    throw err
  } finally {
    await srcHandle.close().catch(() => undefined)
  }
}
