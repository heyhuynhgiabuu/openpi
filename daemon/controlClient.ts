import fs from 'node:fs'
import net from 'node:net'
import { controlResponseSchema, type ControlRequest } from './controlProtocol'
import { inspectDaemonLock } from './lock'
import { errorCodeOf } from './lockGuard'

const MAX_RESPONSE_BYTES = 256 * 1024

export type ControlClientResult =
  | { readonly kind: 'ok'; readonly result: unknown }
  | { readonly kind: 'error'; readonly error: string; readonly code?: string }
  | { readonly kind: 'unavailable'; readonly reason?: string }
  | { readonly kind: 'timeout' }

export interface ControlClientOptions {
  readonly timeoutMs?: number
  readonly platform?: NodeJS.Platform
  readonly uid?: number
}

function validateSocketFile(socketPath: string, options?: ControlClientOptions): string | null {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') return 'Control socket is not supported on Windows'
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(socketPath)
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') return null
    return error instanceof Error ? error.message : String(error)
  }
  if (stat.isSymbolicLink() || !stat.isSocket()) {
    return `Control socket path is not a Unix domain socket: ${socketPath}`
  }
  const expectedUid = options?.uid ?? process.getuid?.()
  if (expectedUid !== undefined && stat.uid !== expectedUid) {
    return `Control socket is not owned by the current user: ${socketPath}`
  }
  if ((stat.mode & 0o077) !== 0) {
    return `Control socket has unsafe permissions (expected chmod 600): ${socketPath}`
  }
  return null
}

/**
 * Sends a single request over the local POSIX control socket and validates the JSON envelope.
 * Refuses symlinks, non-sockets, wrong-UID sockets, and group/world-accessible sockets.
 */
export function sendControlRequest(
  socketPath: string,
  request: ControlRequest,
  options?: ControlClientOptions
): Promise<ControlClientResult> {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') {
    return Promise.resolve({
      kind: 'unavailable',
      reason: 'Control socket is not supported on Windows',
    })
  }
  const validationError = validateSocketFile(socketPath, options)
  if (validationError) {
    return Promise.resolve({ kind: 'unavailable', reason: validationError })
  }
  if (!fs.existsSync(socketPath)) {
    return Promise.resolve({ kind: 'unavailable' })
  }

  const timeoutMs = options?.timeoutMs ?? 3_000
  return new Promise((resolve) => {
    let settled = false
    let buffered = ''
    const socket = net.createConnection(socketPath)
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve({ kind: 'timeout' })
    }, timeoutMs)
    timer.unref()

    const finish = (outcome: ControlClientResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(outcome)
    }

    socket.once('connect', () => {
      socket.write(`${JSON.stringify(request)}\n`, 'utf8')
    })

    socket.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8')
      if (Buffer.byteLength(buffered, 'utf8') > MAX_RESPONSE_BYTES) {
        finish({ kind: 'error', error: 'Control response exceeded size limit', code: 'too_large' })
        return
      }
      const nl = buffered.indexOf('\n')
      if (nl === -1) return
      const line = buffered.slice(0, nl).trim()
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        finish({ kind: 'error', error: 'Invalid JSON from control socket', code: 'bad_json' })
        return
      }
      const parsed = controlResponseSchema.safeParse(raw)
      if (!parsed.success) {
        finish({ kind: 'error', error: 'Malformed control response', code: 'bad_response' })
        return
      }
      if (parsed.data.ok) {
        finish({ kind: 'ok', result: parsed.data.result })
      } else {
        const errResult: ControlClientResult = parsed.data.code
          ? { kind: 'error', error: parsed.data.error, code: parsed.data.code }
          : { kind: 'error', error: parsed.data.error }
        finish(errResult)
      }
    })

    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') {
        finish({ kind: 'unavailable' })
      } else {
        finish({ kind: 'unavailable', reason: error.message })
      }
    })

    socket.once('close', () => {
      if (!settled) {
        finish({ kind: 'unavailable', reason: 'Control socket closed without a response' })
      }
    })
  })
}

export async function waitForDaemonExit(
  dataDir: string,
  pid: number,
  waitMs: number
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, waitMs)
  while (true) {
    const lock = inspectDaemonLock(dataDir)
    if (lock.status !== 'live' || lock.info.pid !== pid) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
