import fs from 'node:fs'
import type { IncomingMessage, Server } from 'node:http'
import net from 'node:net'
import {
  buildExpectedHostHeaders,
  checkRequestHost,
  checkRequestOrigin,
} from '../../daemon/httpOrigin'
import { withFileMutex } from '../../daemon/lockGuard'
import type { RemoteServerOptions, RunningRemoteServer } from './server'

export interface ListenerOriginOptions {
  readonly trustProxy: boolean
  readonly allowedOrigins: readonly string[]
  readonly isUnixSocket: boolean
}

export interface BoundServerState {
  expectedHosts: ReadonlySet<string> | null
  listener?: ListenerOriginOptions
}

export const DEFAULT_REMOTE_PORT = 8787
export const DEFAULT_REMOTE_HOST = '0.0.0.0'
const LOOPBACK_HOSTS = new Map<string, string>([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', '127.0.0.1'],
  ['::1', '::1'],
  ['[::1]', '::1'],
])

export const SSE_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  connection: 'keep-alive',
} as const

export function parseConversationIdParam(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null
  const num = Number(raw)
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

export function checkServerHost(
  options: Pick<RemoteServerOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'>,
  request: IncomingMessage,
  state?: BoundServerState
): string | null {
  return checkRequestHost(request, {
    trustProxy: options.trustProxy,
    isUnixSocket: Boolean(options.socketPath),
    expectedHosts: state?.expectedHosts ?? null,
  })
}

export function checkServerOrigin(
  options: Pick<RemoteServerOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'>,
  request: IncomingMessage,
  state?: BoundServerState
): string | null {
  return checkRequestOrigin(request, {
    allowedOrigins: options.allowedOrigins ? new Set(options.allowedOrigins) : undefined,
    trustProxy: options.trustProxy,
    isUnixSocket: Boolean(options.socketPath),
    expectedHosts: state?.expectedHosts ?? null,
  })
}

export function resolveRemoteBind(
  explicitPort?: number,
  env: NodeJS.ProcessEnv = process.env
): { host: string; port: number } {
  const rawHost = env.COCA_REMOTE_HOST?.trim()
  let host = DEFAULT_REMOTE_HOST
  if (rawHost) {
    const allowed = LOOPBACK_HOSTS.get(rawHost.toLowerCase())
    if (!allowed) {
      throw new Error(
        `Invalid COCA_REMOTE_HOST "${rawHost}": only loopback hosts (127.0.0.1, localhost, ::1) are allowed`
      )
    }
    host = allowed
  }
  if (explicitPort !== undefined) return { host, port: explicitPort }
  const rawPort = env.COCA_REMOTE_PORT?.trim()
  if (rawPort && /^(?:0|[1-9]\d{0,4})$/.test(rawPort)) {
    const parsed = Number(rawPort)
    if (parsed <= 65535) return { host, port: parsed }
  }
  return { host, port: DEFAULT_REMOTE_PORT }
}

function isSocketPathLive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = net.createConnection(socketPath)
    const timer = setTimeout(() => {
      client.destroy()
      resolve(true)
    }, 300)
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

async function prepareUnixSocketPath(socketPath: string): Promise<void> {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(socketPath)
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') return
    throw error
  }
  if (!stat.isSocket()) {
    throw new Error(`Refusing to overwrite non-socket file at ${socketPath}`)
  }
  if (await isSocketPathLive(socketPath)) {
    throw new Error(`Unix socket is already in use by another process: ${socketPath}`)
  }
  fs.unlinkSync(socketPath)
}

export function listenRemoteServer(
  server: Server,
  target: {
    port: number
    host?: string
    socketPath?: string
    allowedOrigins?: readonly string[]
  },
  state?: BoundServerState
): Promise<RunningRemoteServer> {
  if (target.socketPath) {
    const socketPath = target.socketPath
    // Serialize stale-socket recovery and bind across separate data dirs targeting one path.
    return withFileMutex(`${socketPath}.lock`, async () => {
      await prepareUnixSocketPath(socketPath)
      return new Promise<RunningRemoteServer>((resolve, reject) => {
        const onError = (error: Error): void => {
          reject(error)
        }
        server.once('error', onError)
        server.listen(socketPath, () => {
          server.off('error', onError)
          if (process.platform !== 'win32') {
            try {
              fs.chmodSync(socketPath, 0o600)
            } catch (error) {
              // Caller already holds `${socketPath}.lock`; close directly to avoid deadlock.
              void closeServerUnlocked(server, socketPath).finally(() => reject(error))
              return
            }
          }
          resolve({
            port: 0,
            socketPath,
            stop: () => closeRemoteServer(server, socketPath),
          })
        })
      })
    })
  }
  return new Promise((resolve, reject) => {
    const bindHost = target.host ?? '0.0.0.0'
    const onError = (error: Error): void => {
      reject(error)
    }
    server.once('error', onError)
    server.listen(target.port, bindHost, () => {
      server.off('error', onError)
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : target.port
      if (state) {
        const resolvedHost = typeof address === 'object' && address ? address.address : bindHost
        state.expectedHosts = buildExpectedHostHeaders(
          resolvedHost,
          port,
          target.allowedOrigins,
          bindHost
        )
      }
      resolve({ port, stop: () => closeRemoteServer(server) })
    })
  })
}

function closeServerUnlocked(server: Server, socketPath?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // Node/libuv unlinks Unix `socketPath` inside `server.close()` before this callback runs.
    server.close((error) => {
      if (socketPath) {
        try {
          if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
        } catch {
          // Best-effort Unix socket cleanup.
        }
      }
      if (error) reject(error)
      else resolve()
    })
    server.closeAllConnections()
  })
}

/**
 * Closes a remote server. For Unix sockets, holds `${socketPath}.lock` across
 * `server.close()` because libuv unlinks `socketPath` unconditionally before
 * the close callback runs, so shutdown must serialize against starting servers.
 */
export function closeRemoteServer(server: Server, socketPath?: string): Promise<void> {
  if (!socketPath) return closeServerUnlocked(server)
  return withFileMutex(`${socketPath}.lock`, () => closeServerUnlocked(server, socketPath))
}
