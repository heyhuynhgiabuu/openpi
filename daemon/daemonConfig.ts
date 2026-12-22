import fs from 'node:fs'
import path from 'node:path'
import { daemonConfigSchema, type DaemonConfig } from './daemonConfigSchema'
import { errorCodeOf, writeFileAtomicPrivate } from './lockGuard'

export const DAEMON_CONFIG_FILENAME = 'daemon.json'
const MAX_CONFIG_FILE_BYTES = 32 * 1024

export { daemonConfigSchema, type DaemonConfig }
export {
  applyDaemonConfigSet,
  DAEMON_CONFIG_KEYS,
  isDaemonConfigKey,
  type DaemonConfigKey,
} from './daemonConfigSet'

export interface DaemonConfigIoOptions {
  readonly platform?: NodeJS.Platform
  readonly uid?: number
}

export function daemonConfigPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), DAEMON_CONFIG_FILENAME)
}

/**
 * Reads `<dataDir>/daemon.json` without following symlinks and enforces owner UID
 * and `0600` permissions on POSIX. Returns `null` when absent.
 */
export function readDaemonConfig(
  dataDir: string,
  options?: DaemonConfigIoOptions
): DaemonConfig | null {
  const platform = options?.platform ?? process.platform
  const filePath = daemonConfigPath(dataDir)
  let linkStat: fs.BigIntStats
  try {
    linkStat = fs.lstatSync(filePath, { bigint: true })
  } catch (err) {
    if (errorCodeOf(err) === 'ENOENT') return null
    throw err
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error(`Daemon config must be a regular file (symlinks rejected): ${filePath}`)
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(filePath, flags)
  let rawText: string
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile()) {
      throw new Error(`Daemon config must be a regular file: ${filePath}`)
    }
    if (stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error(`Daemon config changed while opening: ${filePath}`)
    }
    if (platform !== 'win32') {
      const expectedUid = options?.uid ?? process.getuid?.()
      if (expectedUid !== undefined && Number(stat.uid) !== expectedUid) {
        throw new Error(`Daemon config must be owned by the current user: ${filePath}`)
      }
      if ((stat.mode & 0o077n) !== 0n) {
        throw new Error(
          `Daemon config must not be group or world accessible (chmod 600): ${filePath}`
        )
      }
    }
    if (stat.size > BigInt(MAX_CONFIG_FILE_BYTES)) {
      throw new Error(`Daemon config exceeds ${MAX_CONFIG_FILE_BYTES} bytes: ${filePath}`)
    }
    const size = Number(stat.size)
    const buf = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const read = fs.readSync(fd, buf, offset, size - offset, offset)
      if (read === 0) break
      offset += read
    }
    rawText = buf.subarray(0, offset).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const parsed = daemonConfigSchema.safeParse(parsedJson)
  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
      .join('; ')
    throw new Error(`Invalid daemon config in ${filePath}: ${summary}`)
  }
  return parsed.data
}

/** Validates and atomically writes `<dataDir>/daemon.json` with mode `0600`. */
export function writeDaemonConfig(
  dataDir: string,
  config: DaemonConfig,
  options?: DaemonConfigIoOptions
): string {
  const platform = options?.platform ?? process.platform
  const validated = daemonConfigSchema.parse(config)
  const dir = path.resolve(dataDir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const targetPath = daemonConfigPath(dir)
  try {
    const existing = fs.lstatSync(targetPath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite non-regular daemon config at ${targetPath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  const payload = Buffer.from(`${JSON.stringify(validated, null, 2)}\n`, 'utf8')
  writeFileAtomicPrivate(targetPath, payload)
  if (platform !== 'win32') fs.chmodSync(targetPath, 0o600)
  return targetPath
}
