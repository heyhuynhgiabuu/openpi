import fs from 'node:fs'
import path from 'node:path'
import { canonicalPath } from '../backupManifest'
import type { DaemonConfig } from '../daemonConfig'
import { legacyDefaultDataDir } from '../hostConfig'
import type { DoctorCheck } from './doctorCommand'
import { defaultServiceRunner, type ServiceRunner } from './serviceBackends'
import { inspectLegacyService } from './serviceLegacy'

function findInPath(
  binaryName: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string | null {
  const pathRaw = env.PATH
  const dirs = (pathRaw ?? '').split(path.delimiter).filter(Boolean)
  const fallbacks =
    pathRaw !== undefined || platform === 'win32'
      ? []
      : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  for (const dir of [...dirs, ...fallbacks]) {
    const candidate = path.join(dir, binaryName)
    try {
      if (!fs.statSync(candidate).isFile()) continue
      fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
      return candidate
    } catch {
      // Continue searching remaining PATH entries.
    }
  }
  return null
}

export function checkCloudflared(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): DoctorCheck {
  const bin = findInPath(platform === 'win32' ? 'cloudflared.exe' : 'cloudflared', env, platform)
  return bin
    ? { name: 'cloudflared', status: 'ok', detail: bin }
    : {
        name: 'cloudflared',
        status: 'warn',
        detail: 'cloudflared not found in PATH (optional; needed only for Cloudflare Tunnel)',
      }
}

export function checkAllowedOrigins(config: DaemonConfig | null): DoctorCheck {
  if (config?.trustProxy !== true) {
    return { name: 'allowed_origins', status: 'ok', detail: 'trustProxy off' }
  }
  const origins = config.allowedOrigins ?? []
  if (origins.length === 0) {
    return {
      name: 'allowed_origins',
      status: 'warn',
      detail: 'trustProxy is true but allowedOrigins is empty (set explicit https:// origin)',
    }
  }
  const nonHttps = origins.filter((origin) => !origin.startsWith('https://'))
  if (nonHttps.length > 0) {
    return {
      name: 'allowed_origins',
      status: 'warn',
      detail: `trustProxy is true with non-HTTPS allowedOrigins: ${nonHttps.join(', ')}`,
    }
  }
  return { name: 'allowed_origins', status: 'ok', detail: origins.join(', ') }
}

export function checkCfAccessConfig(config: DaemonConfig | null): DoctorCheck {
  if (!config?.cfAccessTeam && !config?.cfAccessAud) {
    return { name: 'cf_access', status: 'ok', detail: 'not configured (optional)' }
  }
  if (config.trustProxy !== true) {
    return {
      name: 'cf_access',
      status: 'warn',
      detail: `${config.cfAccessTeam} configured without trustProxy: true`,
    }
  }
  if (config.socketPath) {
    return {
      name: 'cf_access',
      status: 'warn',
      detail: `${config.cfAccessTeam} combined with socketPath (all socket HTTP requests require a CF Access JWT)`,
    }
  }
  return { name: 'cf_access', status: 'ok', detail: config.cfAccessTeam ?? 'configured' }
}

export function checkDevPreviewConfig(config: DaemonConfig | null): DoctorCheck {
  if (config?.previewPort === undefined || !config.previewBaseDomain) {
    return { name: 'dev_preview', status: 'ok', detail: 'not configured (optional)' }
  }
  if (config.previewBaseDomain !== 'localhost' && config.trustProxy !== true) {
    return {
      name: 'dev_preview',
      status: 'warn',
      detail: `previewBaseDomain ${config.previewBaseDomain} configured without trustProxy: true`,
    }
  }
  return {
    name: 'dev_preview',
    status: 'ok',
    detail: `p-*.${config.previewBaseDomain} -> 127.0.0.1:${config.previewPort}`,
  }
}

export function checkGondolin(options: {
  readonly repoRoot: string
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly homeDir: string
  readonly env: NodeJS.ProcessEnv
}): DoctorCheck {
  const { repoRoot, platform, arch, homeDir, env } = options
  if (platform !== 'darwin' && platform !== 'linux') {
    return {
      name: 'gondolin',
      status: 'warn',
      detail: `optional micro-VM backend unsupported on ${platform}/${arch}`,
    }
  }
  const nativeDir = path.join(
    repoRoot,
    'node_modules',
    '@earendil-works',
    `gondolin-native-${platform}-${arch}`
  )
  if (!fs.existsSync(nativeDir)) {
    return {
      name: 'gondolin',
      status: 'warn',
      detail: `gondolind native package not installed for ${platform}/${arch} (optional)`,
    }
  }
  const krunDir = path.join(
    repoRoot,
    'node_modules',
    '@earendil-works',
    `gondolin-krun-runner-${platform}-${arch}`
  )
  const hasKrun = fs.existsSync(krunDir)
  const qemuBin = findInPath(
    arch === 'arm64' ? 'qemu-system-aarch64' : 'qemu-system-x86_64',
    env,
    platform
  )
  const vmm = hasKrun ? 'libkrun' : qemuBin ? 'qemu' : null
  if (!vmm) {
    return {
      name: 'gondolin',
      status: 'warn',
      detail: 'neither libkrun runner nor qemu found (optional; needed only for Micro-VM sessions)',
    }
  }
  const cacheDir =
    env.GONDOLIN_GUEST_DIR?.trim() || path.join(homeDir, '.cache', 'gondolin', 'images')
  const cached = fs.existsSync(cacheDir)
  return {
    name: 'gondolin',
    status: 'ok',
    detail: cached
      ? `${vmm} ready (guest cache: ${cacheDir})`
      : `${vmm} ready (guest image downloads on first Micro-VM start)`,
  }
}

export function checkLegacyService(
  platform: NodeJS.Platform,
  homeDir: string,
  runner: ServiceRunner = defaultServiceRunner
): DoctorCheck | null {
  if (platform !== 'darwin' && platform !== 'linux') return null
  const legacy = inspectLegacyService({ platform, homeDir, runner })
  if (!legacy || (!legacy.installed && !legacy.loaded)) return null
  const dirNote = legacy.dataDir ? ` (dataDir: ${legacy.dataDir})` : ''
  return {
    name: 'legacy_service',
    status: 'warn',
    detail: `Legacy OpenPi service found at ${legacy.filePath}${dirNote}; run 'coca service uninstall --legacy' after migrating`,
  }
}

export function checkLegacyDataDirs(
  activeDataDir: string,
  options: {
    readonly env: NodeJS.ProcessEnv
    readonly platform: NodeJS.Platform
    readonly homeDir: string
  }
): DoctorCheck | null {
  const activeCanonical = canonicalPath(activeDataDir)
  const pathApi = options.platform === 'win32' ? path.win32 : path.posix
  const candidates = [
    ...new Set([pathApi.join(options.homeDir, '.openpi-daemon'), legacyDefaultDataDir(options)]),
  ]
  const found = candidates.filter((candidate) => {
    try {
      if (canonicalPath(candidate) === activeCanonical) return false
      fs.lstatSync(candidate)
      return true
    } catch {
      return false
    }
  })
  if (found.length === 0) return null
  return {
    name: 'legacy_data_dir',
    status: 'warn',
    detail: `Legacy data dir(s) present (${found.join(', ')}); rollback copy holds master.key/credentials and stays protected by Coca's default sandbox roots`,
  }
}
