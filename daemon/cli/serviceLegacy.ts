import fs from 'node:fs'
import path from 'node:path'
import { errorCodeOf } from '../lockGuard'
import type { ServiceRunner } from './serviceBackends'
import {
  parseServiceDataDir,
  parseServiceWorkingDir,
  serviceMatchesRepo,
  type ServicePlatform,
} from './serviceFiles'

export const LEGACY_LAUNCHD_LABEL = 'com.openpi.daemon'
export const LEGACY_SYSTEMD_UNIT = 'openpi-daemon.service'

export interface LegacyServiceStatus {
  readonly installed: boolean
  readonly loaded: boolean
  readonly filePath: string
  readonly dataDir: string | null
  readonly workingDir: string | null
}

export function legacyServiceFilePath(platform: NodeJS.Platform, homeDir: string): string | null {
  if (platform === 'darwin') {
    return path.posix.join(homeDir, 'Library', 'LaunchAgents', `${LEGACY_LAUNCHD_LABEL}.plist`)
  }
  if (platform === 'linux') {
    return path.posix.join(homeDir, '.config', 'systemd', 'user', LEGACY_SYSTEMD_UNIT)
  }
  return null
}

function readLegacyFileIfRegular(filePath: string): string | null {
  try {
    const linkStat = fs.lstatSync(filePath, { bigint: true })
    if (linkStat.isSymbolicLink() || !linkStat.isFile()) return null
    const flags =
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
    const fd = fs.openSync(filePath, flags)
    try {
      const stat = fs.fstatSync(fd, { bigint: true })
      if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) return null
      return fs.readFileSync(fd, 'utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return null
  }
}

export function readLegacyServiceDataDir(
  platform: ServicePlatform,
  homeDir: string
): string | null {
  const filePath = legacyServiceFilePath(platform, homeDir)
  if (!filePath) return null
  const content = readLegacyFileIfRegular(filePath)
  if (!content) return null
  const parsed = parseServiceDataDir(platform, content)
  return parsed ? path.resolve(parsed) : null
}

function isLegacySystemdStopped(runner: ServiceRunner): boolean {
  const st = runner('systemctl', ['--user', 'is-active', LEGACY_SYSTEMD_UNIT])
  const state = st.stdout.trim()
  return !st.ok && (state === 'inactive' || state === 'failed' || state === 'unknown')
}

function legacyPathPresent(filePath: string): boolean {
  try {
    fs.lstatSync(filePath)
    return true
  } catch (err) {
    return errorCodeOf(err) !== 'ENOENT'
  }
}

export function inspectLegacyService(options: {
  readonly platform: ServicePlatform
  readonly homeDir: string
  readonly runner: ServiceRunner
}): LegacyServiceStatus | null {
  const filePath = legacyServiceFilePath(options.platform, options.homeDir)
  if (!filePath) return null
  const exists = legacyPathPresent(filePath)
  const content = exists ? readLegacyFileIfRegular(filePath) : null
  const loaded =
    options.platform === 'darwin'
      ? options.runner('launchctl', ['list', LEGACY_LAUNCHD_LABEL]).ok
      : options.runner('systemctl', ['--user', 'is-active', LEGACY_SYSTEMD_UNIT]).ok
  return {
    installed: exists,
    loaded,
    filePath,
    dataDir: content
      ? (() => {
          const parsed = parseServiceDataDir(options.platform, content)
          return parsed ? path.resolve(parsed) : null
        })()
      : null,
    workingDir: content ? parseServiceWorkingDir(options.platform, content) : null,
  }
}

function manualUnloadHint(
  platform: ServicePlatform,
  filePath: string,
  uid: number | undefined
): string {
  if (platform === 'darwin') {
    return uid !== undefined
      ? `launchctl bootout gui/${uid}/${LEGACY_LAUNCHD_LABEL} && rm ${JSON.stringify(filePath)}`
      : `launchctl unload -w ${JSON.stringify(filePath)} && rm ${JSON.stringify(filePath)}`
  }
  return `systemctl --user disable --now ${LEGACY_SYSTEMD_UNIT} && rm ${JSON.stringify(filePath)}`
}

export function handleLegacyUninstall(options: {
  readonly platform: ServicePlatform
  readonly homeDir: string
  readonly repoRoot: string
  readonly uid: number | undefined
  readonly runner: ServiceRunner
  readonly writeOut: (line: string) => void
  readonly writeErr: (line: string) => void
}): number {
  const status = inspectLegacyService(options)
  if (!status || (!status.installed && !status.loaded)) {
    options.writeOut('No legacy OpenPi background service is installed or loaded.')
    return 0
  }
  const content = status.installed ? readLegacyFileIfRegular(status.filePath) : null
  if (status.installed) {
    if (!content) {
      options.writeErr(
        `Refusing to remove non-regular or symlink legacy service file at ${status.filePath}.`
      )
      return 1
    }
    if (!serviceMatchesRepo(options.platform, content, options.repoRoot)) {
      options.writeErr(
        `Legacy service ${status.filePath} belongs to a different checkout (${status.workingDir ?? 'unknown WorkingDirectory'}).`
      )
      options.writeErr(
        `If you intend to remove it, run: ${manualUnloadHint(options.platform, status.filePath, options.uid)}`
      )
      return 1
    }
  }
  if (options.platform === 'darwin') {
    if (status.loaded) {
      let unloaded = false
      if (options.uid !== undefined) {
        unloaded = options.runner('launchctl', [
          'bootout',
          `gui/${options.uid}/${LEGACY_LAUNCHD_LABEL}`,
        ]).ok
      }
      if (!unloaded && status.installed) {
        unloaded = options.runner('launchctl', ['unload', '-w', status.filePath]).ok
      }
      if (!unloaded) {
        options.writeErr(`Failed to unload legacy LaunchAgent; keeping ${status.filePath}.`)
        return 1
      }
    }
  } else {
    const disabled = options.runner('systemctl', [
      '--user',
      'disable',
      '--now',
      LEGACY_SYSTEMD_UNIT,
    ])
    if (!disabled.ok) {
      if (!isLegacySystemdStopped(options.runner)) {
        const stopped = options.runner('systemctl', ['--user', 'stop', LEGACY_SYSTEMD_UNIT])
        if (!stopped.ok || !isLegacySystemdStopped(options.runner)) {
          options.writeErr(
            `Failed to stop legacy ${LEGACY_SYSTEMD_UNIT}; keeping ${status.filePath}.`
          )
          return 1
        }
      }
    }
  }
  if (status.installed) fs.unlinkSync(status.filePath)
  if (options.platform === 'linux') options.runner('systemctl', ['--user', 'daemon-reload'])
  options.writeOut(
    status.installed
      ? `Removed legacy OpenPi service file: ${status.filePath} (data directory untouched).`
      : `Unloaded legacy OpenPi service (${options.platform === 'darwin' ? LEGACY_LAUNCHD_LABEL : LEGACY_SYSTEMD_UNIT}).`
  )
  return 0
}
