import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { errorCodeOf } from '../lockGuard'
import {
  assertSafeServiceSpec,
  renderLaunchdPlist,
  renderSystemdUnit,
  serviceFilePath,
  serviceLogPath,
  type ServicePlatform,
  type ServiceSpec,
} from './serviceFiles'

export interface InstallServiceResult {
  readonly filePath: string
  readonly logPath: string
  readonly content: string
}

function ensurePrivateLogFile(dataDir: string, logPath: string): void {
  try {
    const dirStat = fs.lstatSync(dataDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(`Refusing to use non-directory or symlink dataDir: ${dataDir}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  }
  if (process.platform !== 'win32') {
    const dirFlags =
      fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY ?? 0) |
      (fs.constants.O_NOFOLLOW ?? 0) |
      (fs.constants.O_NONBLOCK ?? 0)
    const dirFd = fs.openSync(dataDir, dirFlags)
    try {
      if (!fs.fstatSync(dirFd).isDirectory()) {
        throw new Error(`Refusing to use non-directory dataDir: ${dataDir}`)
      }
      fs.fchmodSync(dirFd, 0o700)
    } finally {
      fs.closeSync(dirFd)
    }
  }
  try {
    const logStat = fs.lstatSync(logPath)
    if (logStat.isSymbolicLink() || !logStat.isFile()) {
      throw new Error(`Refusing to use non-regular or symlink log file: ${logPath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_APPEND |
    (fs.constants.O_NOFOLLOW ?? 0) |
    (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(logPath, flags, 0o600)
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error(`Refusing to write to non-regular log file: ${logPath}`)
    }
    if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600)
  } finally {
    fs.closeSync(fd)
  }
}

export function installServiceFiles(options: {
  readonly platform: ServicePlatform
  readonly homeDir: string
  readonly spec: ServiceSpec
  readonly dryRun?: boolean
}): InstallServiceResult {
  const filePath = serviceFilePath(options.platform, options.homeDir)
  if (!filePath) throw new Error(`Unsupported service platform: ${options.platform}`)
  const safeSpec = assertSafeServiceSpec(options.spec)
  const logPath = serviceLogPath(safeSpec.dataDir)
  const content =
    options.platform === 'darwin' ? renderLaunchdPlist(safeSpec) : renderSystemdUnit(safeSpec)
  if (options.dryRun) return { filePath, logPath, content }

  ensurePrivateLogFile(safeSpec.dataDir, logPath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  try {
    if (fs.lstatSync(filePath).isDirectory()) {
      throw new Error(`Refusing to overwrite directory at ${filePath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o644 })
    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o644)
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp unit file.
    }
    throw err
  }
  return { filePath, logPath, content }
}

export interface RemoveServiceResult {
  readonly filePath: string
  readonly removed: boolean
}

export function removeServiceFile(platform: ServicePlatform, homeDir: string): RemoveServiceResult {
  const filePath = serviceFilePath(platform, homeDir)
  if (!filePath) throw new Error(`Unsupported service platform: ${platform}`)
  try {
    if (fs.lstatSync(filePath).isDirectory()) {
      throw new Error(`Refusing to remove directory at ${filePath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) === 'ENOENT') return { filePath, removed: false }
    throw err
  }
  fs.unlinkSync(filePath)
  return { filePath, removed: true }
}
