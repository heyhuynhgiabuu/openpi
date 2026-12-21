import fs from 'node:fs'
import path from 'node:path'
import { LOCAL_ATTACH_TOKEN_FILENAME } from '../../daemon/localAttach'

export type DaemonAttachTarget =
  | { readonly kind: 'http'; readonly origin: string; readonly targetKey: string }
  | {
      readonly kind: 'unix'
      readonly socketPath: string
      readonly tokenPath: string
      readonly targetKey: string
    }

export type ElectronStartupMode =
  | { readonly mode: 'embedded' }
  | { readonly mode: 'attach'; readonly target: DaemonAttachTarget }
  | { readonly mode: 'migrate'; readonly keyFilePath: string }

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function readFlagValue(argv: readonly string[], flag: string): string | null {
  let found: string | null = null
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') break
    let value: string | null = null
    if (arg === flag) {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) {
        throw new Error(`Missing value for ${flag}`)
      }
      value = next.trim()
      i += 1
    } else if (arg?.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1).trim()
    }
    if (value !== null) {
      if (!value) throw new Error(`Missing value for ${flag}`)
      if (found !== null) throw new Error(`Duplicate flag: ${flag}`)
      found = value
    }
  }
  return found
}

/** Validates a Unix domain socket path without following symlinks (0600 enforced on POSIX). */
export function validateAttachUnixSocketPath(
  rawSocketPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    throw new Error('Unix socket attach mode is only supported on POSIX systems')
  }
  const trimmed = rawSocketPath.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) {
    throw new Error('Daemon Unix socket path must be an absolute path')
  }
  const stat = fs.lstatSync(trimmed)
  if (stat.isSymbolicLink() || !stat.isSocket()) {
    throw new Error(`Daemon attach path is not a Unix domain socket: ${trimmed}`)
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(
      `Daemon Unix socket must not be group or world accessible (chmod 600): ${trimmed}`
    )
  }
  return trimmed
}

export function parseDaemonAttachTarget(
  rawTarget: string,
  options: { readonly tokenFile?: string | null; readonly platform?: NodeJS.Platform } = {}
): DaemonAttachTarget {
  const platform = options.platform ?? process.platform
  const trimmed = rawTarget.trim()
  if (!trimmed) throw new Error('Daemon attach target cannot be empty')

  if (trimmed.startsWith('unix://')) {
    const socketPath = validateAttachUnixSocketPath(trimmed.slice('unix://'.length), platform)
    const tokenPath = options.tokenFile?.trim()
      ? path.resolve(options.tokenFile.trim())
      : path.join(path.dirname(socketPath), LOCAL_ATTACH_TOKEN_FILENAME)
    return { kind: 'unix', socketPath, tokenPath, targetKey: `unix:${socketPath}` }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid daemon attach target URL: ${trimmed}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('Daemon attach URL must not include embedded credentials')
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Daemon attach URL must be a bare origin without path, query, or fragment')
  }
  if (parsed.protocol === 'https:') {
    return { kind: 'http', origin: parsed.origin, targetKey: parsed.origin }
  }
  if (parsed.protocol === 'http:') {
    if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
      throw new Error(
        `Refusing plaintext HTTP attach target "${parsed.origin}"; use HTTPS or a loopback address`
      )
    }
    return { kind: 'http', origin: parsed.origin, targetKey: parsed.origin }
  }
  throw new Error(`Unsupported daemon attach URL scheme: ${parsed.protocol}`)
}

export function parseElectronStartupMode(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): ElectronStartupMode {
  const migrateKeyFile =
    readFlagValue(argv, '--migrate-credentials-to-key-file') ??
    (env.OPENPI_MIGRATE_KEY_FILE?.trim() || null)
  const attachFlag = readFlagValue(argv, '--attach')
  const envUrl = env.OPENPI_DAEMON_URL?.trim() || null
  const envSocket = env.OPENPI_DAEMON_SOCKET?.trim() || null
  const tokenFile =
    readFlagValue(argv, '--attach-token-file') ?? (env.OPENPI_DAEMON_TOKEN_FILE?.trim() || null)

  const hasAttach = Boolean(attachFlag || envUrl || envSocket)
  if (migrateKeyFile && hasAttach) {
    throw new Error('Cannot combine --migrate-credentials-to-key-file with attach mode')
  }
  if (migrateKeyFile) {
    return { mode: 'migrate', keyFilePath: path.resolve(migrateKeyFile) }
  }
  if (!hasAttach) {
    return { mode: 'embedded' }
  }
  if (attachFlag) {
    return {
      mode: 'attach',
      target: parseDaemonAttachTarget(attachFlag, { tokenFile, platform }),
    }
  }
  if (envSocket) {
    return {
      mode: 'attach',
      target: parseDaemonAttachTarget(`unix://${envSocket}`, { tokenFile, platform }),
    }
  }
  return {
    mode: 'attach',
    target: parseDaemonAttachTarget(envUrl ?? '', { tokenFile, platform }),
  }
}
