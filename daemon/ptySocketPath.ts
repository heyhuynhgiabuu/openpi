import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_UNIX_SOCKET_PATH_BYTES } from './bind'

const ALLOWLIST_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'LANG',
  'TMPDIR',
  'XDG_RUNTIME_DIR',
] as const

/** Builds a minimal non-secret environment for the detached `pty-host` child process. */
export function buildPtyHostEnv(
  socketPath: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  idleExitMs?: number
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { COCA_PTY_HOST_SOCKET: socketPath }
  for (const key of ALLOWLIST_ENV_KEYS) {
    const val = baseEnv[key]
    if (typeof val === 'string') env[key] = val
  }
  for (const [key, val] of Object.entries(baseEnv)) {
    if (key.startsWith('LC_') && typeof val === 'string') env[key] = val
  }
  if (idleExitMs !== undefined && Number.isFinite(idleExitMs)) {
    env.COCA_PTY_HOST_IDLE_MS = String(Math.floor(idleExitMs))
  }
  return env
}

export function resolveDefaultPtyHostScript(): string | null {
  try {
    const nearby = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../pty-host/index.js'
    )
    if (fs.existsSync(nearby)) return nearby
  } catch {
    // Fall back to cwd resolution.
  }
  const built = path.resolve(process.cwd(), 'out/pty-host/index.js')
  return fs.existsSync(built) ? built : null
}

export interface ResolvePtySocketOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly uid?: number
  readonly createDir?: boolean
}

function assertPrivateDir(
  dirPath: string,
  expectedUid: number | undefined,
  label: string,
  allowGroupRead: boolean
): void {
  const stat = fs.lstatSync(dirPath)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory (symlinks rejected): ${dirPath}`)
  }
  if (expectedUid !== undefined && stat.uid !== expectedUid) {
    throw new Error(`${label} must be owned by the current user: ${dirPath}`)
  }
  const mask = allowGroupRead ? 0o022 : 0o077
  if ((stat.mode & mask) !== 0) {
    throw new Error(`${label} has unsafe permissions; run chmod 700: ${dirPath}`)
  }
}

function ensurePrivateSubdir(
  dirPath: string,
  expectedUid: number | undefined,
  label: string
): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(dirPath)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory (symlinks rejected): ${dirPath}`)
  }
  if (expectedUid !== undefined && stat.uid !== expectedUid) {
    throw new Error(`${label} must be owned by the current user: ${dirPath}`)
  }
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(dirPath, 0o700)
  assertPrivateDir(dirPath, expectedUid, label, false)
}

/**
 * Resolves the POSIX Unix socket path for the detached `pty-host` child process.
 * Returns `null` on Windows (`win32`) because Node cannot enforce owner-only named-pipe DACLs.
 */
export function resolvePtyHostSocketPath(
  dataDir: string,
  options?: ResolvePtySocketOptions
): string | null {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') return null
  const env = options?.env ?? process.env
  const expectedUid = options?.uid ?? process.getuid?.()
  const createDir = options?.createDir !== false

  const resolvedDataDir = path.resolve(dataDir)
  if (createDir || fs.existsSync(resolvedDataDir)) {
    assertPrivateDir(resolvedDataDir, expectedUid, 'COCA_DATA_DIR', true)
  }
  const runDir = path.join(resolvedDataDir, 'run')
  const candidate = path.join(runDir, 'pty-host.sock')
  if (Buffer.byteLength(candidate, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
    if (createDir) ensurePrivateSubdir(runDir, expectedUid, 'PTY host run directory')
    return candidate
  }

  const runtimeDir = env.XDG_RUNTIME_DIR?.trim()
  if (runtimeDir && path.isAbsolute(runtimeDir) && fs.existsSync(runtimeDir)) {
    assertPrivateDir(runtimeDir, expectedUid, 'XDG_RUNTIME_DIR', false)
    let canonical = resolvedDataDir
    try {
      canonical = fs.realpathSync(resolvedDataDir)
    } catch {
      // Keep resolved path when dataDir does not exist yet.
    }
    const hash = createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16)
    const fallbackDir = path.join(runtimeDir, 'coca')
    const fallback = path.join(fallbackDir, `pty-${hash}.sock`)
    if (Buffer.byteLength(fallback, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
      if (createDir) ensurePrivateSubdir(fallbackDir, expectedUid, 'PTY host runtime directory')
      return fallback
    }
  }

  throw new Error(
    `PTY host socket path exceeds ${MAX_UNIX_SOCKET_PATH_BYTES} bytes (${candidate}); use a shorter --data-dir`
  )
}

/** Verifies an existing Unix socket file is non-symlink, socket-typed, owner-only (`0600`), and owned by `expectedUid`. */
export function assertOwnedSocketFile(socketPath: string, expectedUid = process.getuid?.()): void {
  const stat = fs.lstatSync(socketPath)
  if (stat.isSymbolicLink() || !stat.isSocket()) {
    throw new Error(`Refusing to connect to non-socket file: ${socketPath}`)
  }
  if (expectedUid !== undefined && stat.uid !== expectedUid) {
    throw new Error(`PTY host socket is not owned by the current user: ${socketPath}`)
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(`PTY host socket has unsafe permissions (expected 0600): ${socketPath}`)
  }
}
