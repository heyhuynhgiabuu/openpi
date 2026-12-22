import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { MAX_UNIX_SOCKET_PATH_BYTES } from './bind'
import { controlRequestSchema, type ControlRequest, type ControlResponse } from './controlProtocol'
import { readControlSocketEnv } from './envVars'
import { errorCodeOf, withFileMutex } from './lockGuard'

const MAX_REQUEST_BYTES = 32 * 1024
const IDLE_TIMEOUT_MS = 5_000
const STALE_PROBE_MS = 300

export interface ResolveControlSocketOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly uid?: number
  readonly createDir?: boolean
}

export interface RunningControlSocket {
  readonly socketPath: string
  stop(): Promise<void>
}

export interface StartControlSocketOptions {
  readonly socketPath: string
  readonly handleRequest: (request: ControlRequest) => Promise<ControlResponse>
  readonly onStop: () => void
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
    const modeHint = allowGroupRead ? 'go-w (e.g. chmod 700)' : 'chmod 700'
    throw new Error(`${label} has unsafe permissions; run ${modeHint}: ${dirPath}`)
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
  if ((stat.mode & 0o077) !== 0) {
    fs.chmodSync(dirPath, 0o700)
  }
  assertPrivateDir(dirPath, expectedUid, label, false)
}

/**
 * Resolves the POSIX control socket path for `dataDir`.
 * Returns `null` on Windows (`win32`) because Node cannot enforce owner-only named-pipe DACLs
 * without native Win32 security descriptors.
 */
export function resolveControlSocketPath(
  dataDir: string,
  options?: ResolveControlSocketOptions
): string | null {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') return null
  const env = options?.env ?? process.env
  const expectedUid = options?.uid ?? process.getuid?.()
  const createDir = options?.createDir !== false

  const explicitEnv = readControlSocketEnv(env)
  const explicit = explicitEnv?.value
  if (explicit) {
    if (!path.isAbsolute(explicit)) {
      throw new Error(`${explicitEnv.source} must be an absolute path: ${explicit}`)
    }
    if (Buffer.byteLength(explicit, 'utf8') > MAX_UNIX_SOCKET_PATH_BYTES) {
      throw new Error(
        `${explicitEnv.source} exceeds ${MAX_UNIX_SOCKET_PATH_BYTES} bytes (macOS sun_path limit): ${explicit}`
      )
    }
    assertPrivateDir(path.dirname(explicit), expectedUid, 'Control socket parent directory', false)
    return explicit
  }

  const resolvedDataDir = path.resolve(dataDir)
  if (createDir || fs.existsSync(resolvedDataDir)) {
    assertPrivateDir(resolvedDataDir, expectedUid, 'COCA_DATA_DIR', true)
  }
  const runDir = path.join(resolvedDataDir, 'run')
  const candidate = path.join(runDir, 'ctl.sock')
  if (Buffer.byteLength(candidate, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
    if (createDir) ensurePrivateSubdir(runDir, expectedUid, 'Control socket run directory')
    return candidate
  }

  const runtimeDir = env.XDG_RUNTIME_DIR?.trim()
  if (runtimeDir && path.isAbsolute(runtimeDir) && fs.existsSync(runtimeDir)) {
    assertPrivateDir(runtimeDir, expectedUid, 'XDG_RUNTIME_DIR', false)
    let canonical = resolvedDataDir
    try {
      canonical = fs.realpathSync(resolvedDataDir)
    } catch {
      // Keep resolved path when dataDir does not yet exist in read-only lookups.
    }
    const hash = createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16)
    const fallbackDir = path.join(runtimeDir, 'coca')
    const fallback = path.join(fallbackDir, `ctl-${hash}.sock`)
    if (Buffer.byteLength(fallback, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
      if (createDir)
        ensurePrivateSubdir(fallbackDir, expectedUid, 'Control socket runtime directory')
      return fallback
    }
  }

  throw new Error(
    `Control socket path exceeds ${MAX_UNIX_SOCKET_PATH_BYTES} bytes (${candidate}); set COCA_CONTROL_SOCKET to a shorter path inside a 0700 directory or use a shorter --data-dir`
  )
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
    client.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(error.code !== 'ECONNREFUSED' && error.code !== 'ENOENT')
    })
  })
}

async function prepareSocketPath(socketPath: string): Promise<void> {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(socketPath)
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isSocket()) {
    throw new Error(`Refusing to overwrite non-socket file at ${socketPath}`)
  }
  if (await isSocketLive(socketPath)) {
    throw new Error(`Control socket is already in use: ${socketPath}`)
  }
  fs.unlinkSync(socketPath)
}

function writeJsonResponse(
  socket: net.Socket,
  response: ControlResponse,
  afterFlush?: () => void
): void {
  if (socket.destroyed) {
    afterFlush?.()
    return
  }
  socket.end(`${JSON.stringify(response)}\n`, 'utf8', () => {
    afterFlush?.()
  })
}

export async function startControlSocket(
  options: StartControlSocketOptions
): Promise<RunningControlSocket> {
  const { socketPath, handleRequest, onStop } = options
  const lockPath = `${socketPath}.lock`
  const sockets = new Set<net.Socket>()
  let stopPromise: Promise<void> | null = null

  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.setTimeout(IDLE_TIMEOUT_MS, () => {
      socket.destroy()
    })
    let buffered = ''
    let handled = false

    const cleanupSocket = (): void => {
      sockets.delete(socket)
    }
    socket.once('close', cleanupSocket)
    socket.once('error', () => {
      socket.destroy()
    })

    socket.on('data', (chunk: Buffer) => {
      if (handled) return
      buffered += chunk.toString('utf8')
      if (Buffer.byteLength(buffered, 'utf8') > MAX_REQUEST_BYTES) {
        handled = true
        writeJsonResponse(socket, { ok: false, error: 'Request too large', code: 'too_large' })
        return
      }
      const nl = buffered.indexOf('\n')
      if (nl === -1) return
      handled = true
      const line = buffered.slice(0, nl).trim()
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        writeJsonResponse(socket, { ok: false, error: 'Invalid JSON request', code: 'bad_json' })
        return
      }
      const parsed = controlRequestSchema.safeParse(raw)
      if (!parsed.success) {
        writeJsonResponse(socket, {
          ok: false,
          error: 'Invalid control request',
          code: 'bad_request',
        })
        return
      }
      const req = parsed.data
      void handleRequest(req)
        .then((response) => {
          if (req.op === 'stop' && response.ok) {
            writeJsonResponse(socket, response, onStop)
          } else {
            writeJsonResponse(socket, response)
          }
        })
        .catch((error: unknown) => {
          writeJsonResponse(socket, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            code: 'internal_error',
          })
        })
    })
  })

  const closeUnlocked = (): Promise<void> =>
    new Promise((resolve) => {
      for (const socket of sockets) socket.destroy()
      sockets.clear()
      server.close(() => {
        try {
          if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
        } catch {
          // Best-effort control socket unlink.
        }
        resolve()
      })
    })

  await withFileMutex(lockPath, async () => {
    await prepareSocketPath(socketPath)
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error)
      server.once('error', onError)
      server.listen(socketPath, () => {
        server.off('error', onError)
        try {
          fs.chmodSync(socketPath, 0o600)
          resolve()
        } catch (error) {
          void closeUnlocked().finally(() => reject(error))
        }
      })
    })
  })

  return {
    socketPath,
    stop(): Promise<void> {
      if (stopPromise) return stopPromise
      stopPromise = withFileMutex(lockPath, closeUnlocked)
      return stopPromise
    },
  }
}
