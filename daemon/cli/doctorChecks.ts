import fs from 'node:fs'
import path from 'node:path'
import type { DaemonConfig } from '../daemonConfig'
import type { DoctorCheck } from './doctorCommand'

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
