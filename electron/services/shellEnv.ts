import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import type { AppInfo } from '../../src/lib/ipc'
import { appInfoSchema } from '../../src/lib/ipc'

export const currentDir = path.dirname(fileURLToPath(import.meta.url))

// ── Login-shell environment enrichment ───────────────────────────────────────
// macOS GUI apps launched from Finder/Dock receive a stripped environment
// (minimal PATH, no proxy or CA vars). Run the user's login shell once at
// startup to harvest PATH plus allowlisted proxy/CA variables without
// overwriting explicit launch environment values.
export const LOGIN_SHELL_ENV_KEYS = [
  'PATH',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
] as const

const LOGIN_SHELL_ENV_SET: ReadonlySet<string> = new Set(LOGIN_SHELL_ENV_KEYS)
const ENV_START_MARKER = '__OPENPI_ENV_START__'
const ENV_END_MARKER = '__OPENPI_ENV_END__'

/** Parse sentinel-bounded `env` output into allowlisted key/value pairs. */
export function parseLoginShellEnvOutput(stdout: string): Record<string, string> {
  const lines = stdout.split('\n')
  const startIdx = lines.findIndex((line) => line.replace(/\r$/, '') === ENV_START_MARKER)
  if (startIdx === -1) return {}
  const endIdx = lines.findIndex(
    (line, idx) => idx > startIdx && line.replace(/\r$/, '') === ENV_END_MARKER
  )
  if (endIdx === -1) return {}

  const parsed: Record<string, string> = {}
  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const line = lines[i]
    if (line === undefined || line.includes('\r') || line.includes('\0')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx)
    if (!LOGIN_SHELL_ENV_SET.has(key)) continue
    const value = line.slice(eqIdx + 1)
    if (!value) continue
    parsed[key] = value
  }
  return parsed
}

export function enrichEnvFromLoginShell(options?: {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  spawn?: typeof spawnSync
}): void {
  const env = options?.env ?? process.env
  const platform = options?.platform ?? process.platform
  const runSpawn = options?.spawn ?? spawnSync
  if (platform === 'win32') return
  const shell = env.SHELL
  if (!shell) return
  try {
    const result = runSpawn(
      shell,
      ['-lc', `echo ${ENV_START_MARKER}; env; echo ${ENV_END_MARKER}`],
      {
        encoding: 'utf-8',
        timeout: 3000,
        env: {
          HOME: env.HOME ?? os.homedir(),
          TERM: 'dumb',
        },
      }
    )
    if (result.status !== 0 || typeof result.stdout !== 'string' || !result.stdout) return
    const harvested = parseLoginShellEnvOutput(result.stdout)
    const loginPath = harvested.PATH
    if (loginPath) {
      const merged = new Set(loginPath.split(':').filter(Boolean))
      for (const p of (env.PATH ?? '').split(':').filter(Boolean)) {
        merged.add(p)
      }
      env.PATH = [...merged].join(':')
    }
    const launchKeysLower = new Set(
      Object.entries(env)
        .filter(([, value]) => Boolean(value))
        .map(([key]) => key.toLowerCase())
    )
    for (const key of LOGIN_SHELL_ENV_KEYS) {
      if (key === 'PATH') continue
      const value = harvested[key]
      if (value && !launchKeysLower.has(key.toLowerCase())) {
        env[key] = value
      }
    }
  } catch {
    // Best-effort — silently continue if the shell does not respond in time
  }
}

export function enrichPathFromLoginShell(): void {
  enrichEnvFromLoginShell()
}

export function resolveAppAssetPath(...segments: string[]): string {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, ...segments)]
    : [path.resolve(currentDir, '../..', ...segments), path.resolve(process.cwd(), ...segments)]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]
}

export function appIconPath(): string {
  if (process.platform === 'win32') return resolveAppAssetPath('icons', 'icon.ico')
  if (process.platform === 'darwin') return resolveAppAssetPath('icons', 'icon.icns')
  return resolveAppAssetPath('icons', 'icon.png')
}

export function dockIconPath(): string {
  return resolveAppAssetPath('icons', 'icon.png')
}

export function releaseChannelFor(version: string): string | null {
  const explicit = process.env.OPENPI_RELEASE_CHANNEL?.trim()
  if (explicit) return explicit
  const prerelease = version.match(/^[^-]+-([0-9A-Za-z.-]+)/)?.[1]?.split('.')[0]
  return prerelease ?? 'beta'
}

export function getAppInfo(): AppInfo {
  const version = app.getVersion()
  return appInfoSchema.parse({
    name: app.getName() || 'OpenPi',
    version,
    releaseChannel: releaseChannelFor(version),
  })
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

export function getAgentDir(): string {
  // Use os.homedir() rather than app.getPath('home'): on macOS Electron, app.getPath('home')
  // calls NSHomeDirectory() and ignores process.env.HOME, breaking HOME-sandboxed launches.
  return path.join(os.homedir() || app.getPath('home'), '.pi', 'agent')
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
