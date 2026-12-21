import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  generateDeviceToken,
  hashDeviceToken,
  type RemoteDeviceStore,
} from '../electron/remote/devices'

export const LOCAL_ATTACH_TOKEN_FILENAME = 'local-attach.token'
const MAX_TOKEN_FILE_BYTES = 256
const TOKEN_FORMAT_RE = /^[A-Za-z0-9_-]{32,128}$/

export function localAttachTokenPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), LOCAL_ATTACH_TOKEN_FILENAME)
}

/**
 * Reads a `local-attach.token` file without following symlinks and enforces
 * owner-only permissions (`0600`) on POSIX. Throws on symlink, wrong file type,
 * group/world permissions, or inode swap. Returns `null` when absent.
 */
export function readLocalAttachTokenFile(
  tokenPath: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  let linkStat: fs.BigIntStats
  try {
    linkStat = fs.lstatSync(tokenPath, { bigint: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error(`Local attach token path must be a regular file: ${tokenPath}`)
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(tokenPath, flags)
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile()) {
      throw new Error(`Local attach token path must be a regular file: ${tokenPath}`)
    }
    if (stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error('Local attach token file changed while opening')
    }
    if (platform !== 'win32' && (stat.mode & 0o077n) !== 0n) {
      throw new Error('Local attach token file must not be group or world accessible (chmod 600)')
    }
    const size = Number(stat.size)
    if (size <= 0 || size > MAX_TOKEN_FILE_BYTES) {
      return null
    }
    const buf = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const read = fs.readSync(fd, buf, offset, size - offset, offset)
      if (read === 0) break
      offset += read
    }
    const text = buf.subarray(0, offset).toString('utf8').trim()
    return TOKEN_FORMAT_RE.test(text) ? text : null
  } finally {
    fs.closeSync(fd)
  }
}

function writeTokenAtomic(tokenPath: string, token: string): void {
  const dir = path.dirname(tokenPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${tokenPath}.${process.pid}.${randomUUID()}.tmp`
  const data = Buffer.from(`${token}\n`, 'utf8')
  const fd = fs.openSync(tmpPath, 'wx', 0o600)
  let closed = false
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
    fs.renameSync(tmpPath, tokenPath)
  } catch (err) {
    if (!closed) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close failure during rollback.
      }
    }
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort temp cleanup.
    }
    throw err
  }
}

/**
 * Ensures `<dataDir>/local-attach.token` holds an active device token for the local
 * Electron thin shell. Reuses an existing active `remote_devices` row across restarts
 * so device lists never bloat; fails closed if a symlink or wrong-mode file exists.
 */
export async function ensureLocalAttachToken(options: {
  readonly dataDir: string
  readonly deviceStore: RemoteDeviceStore
  readonly platform?: NodeJS.Platform
}): Promise<{ readonly deviceId: number; readonly tokenPath: string }> {
  const tokenPath = localAttachTokenPath(options.dataDir)
  const existingToken = readLocalAttachTokenFile(tokenPath, options.platform)
  if (existingToken !== null) {
    const existingRow = await options.deviceStore.findActiveByHash(hashDeviceToken(existingToken))
    if (existingRow) {
      return { deviceId: existingRow.id, tokenPath }
    }
  }
  const freshToken = generateDeviceToken()
  const deviceId = await options.deviceStore.create(
    'local-desktop',
    hashDeviceToken(freshToken),
    new Date()
  )
  try {
    writeTokenAtomic(tokenPath, freshToken)
  } catch (err) {
    await options.deviceStore.revoke(deviceId, new Date()).catch(() => undefined)
    throw err
  }
  return { deviceId, tokenPath }
}

/** Removes `local-attach.token` safely on device revocation (never follows symlinks). */
export function removeLocalAttachTokenFile(tokenPath: string): void {
  try {
    const stat = fs.lstatSync(tokenPath)
    if (!stat.isSymbolicLink() && stat.isFile()) {
      fs.unlinkSync(tokenPath)
    }
  } catch {
    // Already removed or absent.
  }
}
