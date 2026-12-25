import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_UNIX_SOCKET_PATH_BYTES } from './bind'

const STALE_PROBE_MS = 300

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
  const shell = baseEnv.COCA_SHELL
  if (typeof shell === 'string' && shell.trim().length > 0 && !/[\r\n\0]/.test(shell)) {
    env.COCA_SHELL = shell.trim()
  }
  return env
}

export function resolveDefaultPtyHostScript(): string | null {
  try {
    const nearby = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../pty-host/index.js'
    )
    return fs.existsSync(nearby) ? nearby : null
  } catch {
    return null
  }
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

export function assertPrivateParentDir(socketPath: string): void {
  const dir = path.dirname(socketPath)
  const stat = fs.lstatSync(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Invalid PTY dir: ${dir}`)
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) throw new Error(`Unowned PTY dir: ${dir}`)
  if ((stat.mode & 0o077) !== 0) throw new Error(`PTY host parent dir must be 0700: ${dir}`)
}

function isSocketLive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = net.createConnection(socketPath)
    const timer = setTimeout(() => {
      client.destroy()
      resolve(true)
    }, STALE_PROBE_MS)
    timer.unref()
    client.once('connect', () => {
      clearTimeout(timer)
      client.destroy()
      resolve(true)
    })
    client.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(err.code !== 'ECONNREFUSED' && err.code !== 'ENOENT')
    })
  })
}

export async function prepareSocketPath(socketPath: string): Promise<void> {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(socketPath)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return
    throw err
  }
  if (stat.isSymbolicLink() || !stat.isSocket()) throw new Error(`Non-socket file: ${socketPath}`)
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) throw new Error(`Unowned socket: ${socketPath}`)
  if (await isSocketLive(socketPath)) throw new Error(`PTY host socket live: ${socketPath}`)
  fs.unlinkSync(socketPath)
}
