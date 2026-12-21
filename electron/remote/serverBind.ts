import fs from 'node:fs'
import type { IncomingMessage, Server } from 'node:http'
import { checkRequestOrigin } from '../../daemon/httpOrigin'
import type { RemoteServerOptions, RunningRemoteServer } from './server'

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

export function checkServerOrigin(
  options: RemoteServerOptions,
  request: IncomingMessage
): string | null {
  return checkRequestOrigin(request, {
    allowedOrigins: options.allowedOrigins ? new Set(options.allowedOrigins) : undefined,
    trustProxy: options.trustProxy,
    isUnixSocket: Boolean(options.socketPath),
  })
}

export function resolveRemoteBind(
  explicitPort?: number,
  env: NodeJS.ProcessEnv = process.env
): { host: string; port: number } {
  const rawHost = env.OPENPI_REMOTE_HOST?.trim()
  let host = DEFAULT_REMOTE_HOST
  if (rawHost) {
    const allowed = LOOPBACK_HOSTS.get(rawHost.toLowerCase())
    if (!allowed) {
      throw new Error(
        `Invalid OPENPI_REMOTE_HOST "${rawHost}": only loopback hosts (127.0.0.1, localhost, ::1) are allowed`
      )
    }
    host = allowed
  }
  if (explicitPort !== undefined) return { host, port: explicitPort }
  const rawPort = env.OPENPI_REMOTE_PORT?.trim()
  if (rawPort && /^(?:0|[1-9]\d{0,4})$/.test(rawPort)) {
    const parsed = Number(rawPort)
    if (parsed <= 65535) return { host, port: parsed }
  }
  return { host, port: DEFAULT_REMOTE_PORT }
}

export function listenRemoteServer(
  server: Server,
  target: { port: number; host?: string; socketPath?: string }
): Promise<RunningRemoteServer> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    if (target.socketPath) {
      const socketPath = target.socketPath
      try {
        if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
      } catch {
        // Let listen surface any non-removable socket error.
      }
      server.listen(socketPath, () => {
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(socketPath, 0o600)
          } catch (error) {
            void closeRemoteServer(server, socketPath).finally(() => reject(error))
            return
          }
        }
        resolve({ port: 0, socketPath, stop: () => closeRemoteServer(server, socketPath) })
      })
      return
    }
    server.listen(target.port, target.host ?? '0.0.0.0', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : target.port
      resolve({ port, stop: () => closeRemoteServer(server) })
    })
  })
}

export function closeRemoteServer(server: Server, socketPath?: string): Promise<void> {
  return new Promise((resolve, reject) => {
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
