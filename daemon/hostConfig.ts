import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readDataDirEnv, readReleaseChannelEnv } from './envVars'

export interface HostConfig {
  readonly dataDir: string
  readonly agentDir: string
  readonly version: string
  readonly isPackaged: boolean
  readonly resourcesPath?: string
  readonly appPath?: string
}

export interface DataDirOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
}

export interface ResolveHeadlessHostConfigOptions extends DataDirOptions {
  readonly version?: string
  readonly isPackaged?: boolean
  readonly resourcesPath?: string
  readonly appPath?: string
}

/** `pathApi` defaults to the platform's; tests pass `path.win32` or `path.posix`. */
export function isPathInside(
  parentPath: string,
  childPath: string,
  pathApi: path.PlatformPath = path
): boolean {
  const relative = pathApi.relative(parentPath, childPath)
  if (relative === '') return true
  // Only a real `..` segment escapes; names like `..drafts` stay inside.
  if (relative === '..' || relative.startsWith(`..${pathApi.sep}`)) return false
  return !pathApi.isAbsolute(relative)
}

export function getAgentDir(env: NodeJS.ProcessEnv = process.env, homeDir?: string): string {
  const home = homeDir || env.HOME || env.USERPROFILE || os.homedir()
  return path.join(home, '.pi', 'agent')
}

export function releaseChannelFor(
  version: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const explicit = readReleaseChannelEnv(env)
  if (explicit) return explicit
  const prerelease = version.match(/^[^-]+-([0-9A-Za-z.-]+)/)?.[1]?.split('.')[0]
  return prerelease ?? 'beta'
}

export function safeFileStats(filePath: string): Record<string, unknown> {
  try {
    const stats = fs.statSync(filePath)
    return {
      exists: true,
      path: filePath,
      size: stats.size,
      modifiedAt: stats.mtime.toISOString(),
    }
  } catch {
    return { exists: false, path: filePath }
  }
}

export function defaultDataDir(options?: DataDirOptions): string {
  const platform = options?.platform ?? process.platform
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const env = options?.env ?? process.env
  const home = options?.homeDir || env.HOME || env.USERPROFILE || os.homedir()
  if (platform === 'win32') {
    const rawAppData = env.APPDATA?.trim()
    const appData =
      rawAppData && pathApi.isAbsolute(rawAppData)
        ? rawAppData
        : pathApi.join(home, 'AppData', 'Roaming')
    return pathApi.join(appData, 'Coca')
  }
  return pathApi.join(home, '.coca')
}

export function legacyDefaultDataDir(options?: DataDirOptions): string {
  const platform = options?.platform ?? process.platform
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const env = options?.env ?? process.env
  const home = options?.homeDir || env.HOME || env.USERPROFILE || os.homedir()
  if (platform === 'darwin') return pathApi.join(home, 'Library', 'Application Support', 'OpenPi')
  if (platform === 'win32') {
    const rawAppData = env.APPDATA?.trim()
    const appData =
      rawAppData && pathApi.isAbsolute(rawAppData)
        ? rawAppData
        : pathApi.join(home, 'AppData', 'Roaming')
    return pathApi.join(appData, 'OpenPi')
  }
  const rawXdg = env.XDG_CONFIG_HOME?.trim()
  const xdgConfig = rawXdg && pathApi.isAbsolute(rawXdg) ? rawXdg : pathApi.join(home, '.config')
  return pathApi.join(xdgConfig, 'OpenPi')
}

export function knownProtectedDataRoots(activeDataDir: string, options?: DataDirOptions): string[] {
  const platform = options?.platform ?? process.platform
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const env = options?.env ?? process.env
  const home = options?.homeDir || env.HOME || env.USERPROFILE || os.homedir()
  return [
    ...new Set([
      activeDataDir,
      defaultDataDir({ platform, env, homeDir: home }),
      pathApi.join(home, '.openpi-daemon'),
      legacyDefaultDataDir({ platform, env, homeDir: home }),
    ]),
  ]
}

export function resolveHeadlessHostConfig(options?: ResolveHeadlessHostConfigOptions): HostConfig {
  const env = options?.env ?? process.env
  const platform = options?.platform ?? process.platform
  const homeDir = options?.homeDir
  const explicitDataDir = readDataDirEnv(env)
  const dataDir = explicitDataDir
    ? path.resolve(explicitDataDir)
    : defaultDataDir({ platform, env, homeDir })
  const agentDir = getAgentDir(env, homeDir)
  const version = options?.version ?? '0.0.0'
  const isPackaged = options?.isPackaged ?? false
  const config: HostConfig = { dataDir, agentDir, version, isPackaged }
  const withResources =
    options?.resourcesPath !== undefined
      ? { ...config, resourcesPath: options.resourcesPath }
      : config
  if (options?.appPath !== undefined) return { ...withResources, appPath: options.appPath }
  return withResources
}
