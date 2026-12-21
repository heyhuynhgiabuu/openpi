import path from 'node:path'

export const DEFAULT_DAEMON_HOST = '127.0.0.1'
export const DEFAULT_DAEMON_PORT = 8787
/** macOS `sockaddr_un.sun_path` holds 104 bytes including the trailing NUL terminator. */
export const MAX_UNIX_SOCKET_PATH_BYTES = 103

const LOOPBACK_HOSTS = new Map<string, string>([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', '127.0.0.1'],
  ['::1', '::1'],
  ['[::1]', '::1'],
])

export type DaemonBindSpec =
  | {
      readonly kind: 'tcp'
      readonly host: string
      readonly port: number
      readonly allowNonLoopback: boolean
    }
  | {
      readonly kind: 'unix'
      readonly socketPath: string
    }

export interface ResolveDaemonBindOptions {
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly allowNonLoopback?: boolean
  readonly platform?: NodeJS.Platform
}

export function isLoopbackHost(rawHost: string): boolean {
  return LOOPBACK_HOSTS.has(rawHost.trim().toLowerCase())
}

export function formatUrlHost(host: string): string {
  const trimmed = host.trim()
  if (trimmed.includes(':') && !trimmed.startsWith('[')) return `[${trimmed}]`
  return trimmed
}

export function normalizeTcpHost(rawHost: string): string {
  const trimmed = rawHost.trim()
  const loopback = LOOPBACK_HOSTS.get(trimmed.toLowerCase())
  if (loopback) return loopback
  return trimmed
}

export function resolveDaemonBind(options: ResolveDaemonBindOptions = {}): DaemonBindSpec {
  const platform = options.platform ?? process.platform
  const socketPath = options.socketPath?.trim()
  if (socketPath) {
    if (options.host !== undefined && options.host.trim().length > 0) {
      throw new Error('Cannot combine --socket with --host')
    }
    const pathApi = platform === 'win32' ? path.win32 : path.posix
    const resolved = pathApi.resolve(socketPath)
    if (platform !== 'win32' && Buffer.byteLength(resolved, 'utf8') > MAX_UNIX_SOCKET_PATH_BYTES) {
      throw new Error(
        `Unix socket path exceeds ${MAX_UNIX_SOCKET_PATH_BYTES} bytes (macOS sun_path limit): ${resolved}`
      )
    }
    return { kind: 'unix', socketPath: resolved }
  }

  const rawHost = options.host?.trim() || DEFAULT_DAEMON_HOST
  const host = normalizeTcpHost(rawHost)
  const allowNonLoopback = options.allowNonLoopback === true
  if (!isLoopbackHost(host) && !allowNonLoopback) {
    throw new Error(
      `Refusing non-loopback bind "${host}" without explicit opt-in (set allowNonLoopback / --allow-lan)`
    )
  }

  const port = options.port ?? DEFAULT_DAEMON_PORT
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid daemon port: ${String(port)} (expected 0..65535)`)
  }
  return { kind: 'tcp', host, port, allowNonLoopback }
}

/** Validate and canonicalize explicit CSRF allowlist origins (rejects wildcards and paths). */
export function normalizeAllowedOrigins(origins?: readonly string[]): readonly string[] {
  if (!origins || origins.length === 0) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of origins) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (trimmed === '*') {
      throw new Error('Wildcard "*" is forbidden in allowedOrigins')
    }
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      throw new Error(`Invalid allowedOrigin "${trimmed}"`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported allowedOrigin protocol in "${trimmed}" (expected http or https)`)
    }
    if (parsed.origin !== trimmed.replace(/\/$/, '')) {
      throw new Error(`allowedOrigin "${trimmed}" must be a bare origin without path/query/hash`)
    }
    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin)
      result.push(parsed.origin)
    }
  }
  return result
}
