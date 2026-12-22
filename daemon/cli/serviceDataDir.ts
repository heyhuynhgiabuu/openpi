import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { errorCodeOf } from '../lockGuard'
import { readDataDirEnv, withDataDirOverride } from '../envVars'
import { resolveHeadlessHostConfig } from '../hostConfig'
import { parseServiceDataDir, serviceFilePath, type ServicePlatform } from './serviceFiles'
import { readLegacyServiceDataDir } from './serviceLegacy'

export function resolveServiceDataDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  override?: string
): string {
  const trimmed = override?.trim()
  const effectiveEnv = trimmed ? withDataDirOverride(env, trimmed) : env
  return resolveHeadlessHostConfig({ env: effectiveEnv, platform }).dataDir
}

export function readInstalledServiceDataDir(
  platform: ServicePlatform,
  homeDir: string
): string | null {
  const filePath = serviceFilePath(platform, homeDir)
  if (!filePath) return null
  try {
    const parsed = parseServiceDataDir(platform, fs.readFileSync(filePath, 'utf8'))
    return parsed ? path.resolve(parsed) : null
  } catch {
    return null
  }
}

export function resolveEffectiveServiceDataDir(opts: {
  readonly env: NodeJS.ProcessEnv
  readonly platform: NodeJS.Platform
  readonly homeDir?: string
  readonly override?: string
}): string {
  if (opts.override?.trim() || readDataDirEnv(opts.env)) {
    return resolveServiceDataDir(opts.env, opts.platform, opts.override)
  }
  if (opts.platform === 'darwin' || opts.platform === 'linux') {
    const homeDir = opts.homeDir ?? (opts.env.HOME || opts.env.USERPROFILE || os.homedir())
    const cocaUnitPath = serviceFilePath(opts.platform, homeDir)
    let cocaUnitPresent = false
    if (cocaUnitPath) {
      try {
        fs.lstatSync(cocaUnitPath)
        cocaUnitPresent = true
      } catch (err) {
        cocaUnitPresent = errorCodeOf(err) !== 'ENOENT'
      }
    }
    if (cocaUnitPresent) {
      const installed = readInstalledServiceDataDir(opts.platform, homeDir)
      if (installed) return installed
    } else {
      const legacyInstalled = readLegacyServiceDataDir(opts.platform, homeDir)
      if (legacyInstalled) return legacyInstalled
    }
  }
  return resolveServiceDataDir(opts.env, opts.platform)
}
