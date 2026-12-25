import { daemonConfigSchema, type DaemonConfig } from './daemonConfigSchema'

export const DAEMON_CONFIG_KEYS = [
  'host',
  'port',
  'socketPath',
  'localPort',
  'localSocketPath',
  'localAttachToken',
  'ui',
  'webDir',
  'noShell',
  'allowNonLoopback',
  'trustProxy',
  'allowedOrigins',
  'controlEnabled',
  'keyFile',
  'cfAccessTeam',
  'cfAccessAud',
  'previewPort',
  'previewBaseDomain',
  'previewCfAccessAud',
] as const

export type DaemonConfigKey = (typeof DAEMON_CONFIG_KEYS)[number]

function parseBoolFlag(key: string, rawValue: string): boolean {
  const normalized = rawValue.trim().toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  throw new Error(`Invalid boolean for ${key}: "${rawValue}" (expected true or false)`)
}

export function isDaemonConfigKey(raw: string): raw is DaemonConfigKey {
  return (DAEMON_CONFIG_KEYS as readonly string[]).includes(raw)
}

export function applyDaemonConfigSet(
  existing: DaemonConfig,
  key: DaemonConfigKey,
  rawValue: string
): DaemonConfig {
  const next: Record<string, unknown> = { ...existing }
  const trimmed = rawValue.trim()
  const clearing = trimmed === '' || trimmed === 'unset'
  switch (key) {
    case 'host':
    case 'socketPath':
    case 'localSocketPath':
    case 'webDir':
    case 'keyFile':
    case 'cfAccessTeam':
    case 'cfAccessAud':
    case 'previewBaseDomain':
    case 'previewCfAccessAud':
      if (clearing) delete next[key]
      else next[key] = trimmed
      break
    case 'port':
    case 'localPort':
    case 'previewPort':
      if (clearing) {
        delete next[key]
      } else {
        if (!/^(?:0|[1-9]\d{0,4})$/.test(trimmed)) {
          throw new Error(`Invalid ${key} value: "${rawValue}" (expected 0..65535)`)
        }
        next[key] = Number(trimmed)
      }
      break
    case 'ui':
      if (clearing) delete next.ui
      else next.ui = trimmed
      break
    case 'allowedOrigins':
      if (clearing) delete next.allowedOrigins
      else
        next.allowedOrigins = trimmed
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      break
    case 'localAttachToken':
    case 'noShell':
    case 'allowNonLoopback':
    case 'trustProxy':
    case 'controlEnabled':
      if (clearing) delete next[key]
      else next[key] = parseBoolFlag(key, rawValue)
      break
    default: {
      const exhaustive: never = key
      throw new Error(`Unsupported config key: ${String(exhaustive)}`)
    }
  }
  const parsed = daemonConfigSchema.safeParse(next)
  if (parsed.success) return parsed.data
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
    .join('; ')
  const hint =
    key === 'cfAccessTeam' || key === 'cfAccessAud'
      ? ' (edit daemon.json with mode 0600 to set or clear both cfAccessTeam and cfAccessAud together)'
      : ''
  throw new Error(`Invalid daemon config: ${detail}${hint}`)
}
