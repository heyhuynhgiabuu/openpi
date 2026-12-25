import fs from 'node:fs'
import path from 'node:path'
import {
  startRemoteServer,
  type RemoteServerOptions,
  type RunningRemoteServer,
} from '../server/remote/server'
import { MAX_UNIX_SOCKET_PATH_BYTES, type DaemonBindSpec } from './bind'
import { resolveControlSocketPath } from './controlSocket'
import { assertPrivateDir } from './privateDir'
import { resolvePtyHostSocketPath } from './ptySocketPath'

export function resolveReservedSocketPaths(
  dataDir: string,
  options: {
    readonly env: NodeJS.ProcessEnv
    readonly platform: NodeJS.Platform
    readonly includeControl: boolean
  }
): { readonly controlSocketPath: string | null; readonly ptySocketPath: string | null } {
  const controlSocketPath = options.includeControl
    ? resolveControlSocketPath(dataDir, {
        env: options.env,
        platform: options.platform,
        createDir: false,
      })
    : null
  let ptySocketPath: string | null = null
  try {
    ptySocketPath = resolvePtyHostSocketPath(dataDir, {
      env: options.env,
      platform: options.platform,
      createDir: false,
    })
  } catch {
    ptySocketPath = null
  }
  return { controlSocketPath, ptySocketPath }
}

export interface LocalListenerOptions {
  readonly localPort?: number
  readonly localSocketPath?: string
}

export interface ValidateLocalListenersInput extends LocalListenerOptions {
  readonly primaryBind: DaemonBindSpec
  readonly controlSocketPath?: string | null
  readonly ptySocketPath?: string | null
  readonly platform?: NodeJS.Platform
  readonly uid?: number
  /** Preflight allows a missing parent dir if the user hasn't created it yet; runtime requires it. */
  readonly requireParentDirExists?: boolean
}

export interface ResolvedLocalListeners {
  readonly localPort?: number
  readonly localSocketPath?: string
}

export interface StartedLocalListeners {
  readonly servers: readonly RunningRemoteServer[]
  readonly localPort?: number
  readonly localSocketPath?: string
  stop(): Promise<void>
}

function canonicalSocketTarget(socketPath: string): string {
  const resolved = path.posix.resolve(socketPath)
  try {
    const parentReal = fs.realpathSync.native(path.posix.dirname(resolved))
    return path.posix.join(parentReal, path.posix.basename(resolved))
  } catch {
    return resolved
  }
}

function pathsCollide(candidate: string, other: string): boolean {
  const resolvedA = path.posix.resolve(candidate)
  const resolvedB = path.posix.resolve(other)
  if (resolvedA === resolvedB) return true
  return canonicalSocketTarget(resolvedA) === canonicalSocketTarget(resolvedB)
}

export function validateLocalListeners(input: ValidateLocalListenersInput): ResolvedLocalListeners {
  const platform = input.platform ?? process.platform
  const uid = input.uid ?? (platform === 'win32' ? undefined : process.getuid?.())
  let localPort: number | undefined
  if (input.localPort !== undefined) {
    if (!Number.isInteger(input.localPort) || input.localPort < 0 || input.localPort > 65535) {
      throw new Error(`Invalid localPort: ${String(input.localPort)} (expected 0..65535)`)
    }
    if (
      input.primaryBind.kind === 'tcp' &&
      input.localPort > 0 &&
      input.localPort === input.primaryBind.port
    ) {
      throw new Error(
        `localPort (${input.localPort}) must not collide with primary port (${input.primaryBind.port})`
      )
    }
    localPort = input.localPort
  }

  let localSocketPath: string | undefined
  if (input.localSocketPath !== undefined) {
    const trimmed = input.localSocketPath.trim()
    if (!trimmed) {
      throw new Error('localSocketPath must be a non-empty absolute path')
    }
    if (platform === 'win32') {
      throw new Error('localSocketPath is only supported on POSIX platforms')
    }
    if (!path.posix.isAbsolute(trimmed)) {
      throw new Error(`localSocketPath must be an absolute path: ${trimmed}`)
    }
    const resolved = path.posix.resolve(trimmed)
    if (Buffer.byteLength(resolved, 'utf8') > MAX_UNIX_SOCKET_PATH_BYTES) {
      throw new Error(
        `localSocketPath exceeds ${MAX_UNIX_SOCKET_PATH_BYTES} bytes (macOS sun_path limit): ${resolved}`
      )
    }
    const reserved: Array<[string, string]> = []
    if (input.primaryBind.kind === 'unix') {
      reserved.push(['primary socketPath', input.primaryBind.socketPath])
    }
    if (input.controlSocketPath) {
      reserved.push(['controlSocketPath', input.controlSocketPath])
    }
    if (input.ptySocketPath) {
      reserved.push(['ptySocketPath', input.ptySocketPath])
    }
    for (const [label, other] of reserved) {
      if (pathsCollide(resolved, other)) {
        throw new Error(`localSocketPath (${resolved}) must not collide with ${label} (${other})`)
      }
    }
    const parentDir = path.posix.dirname(resolved)
    const requireExists = input.requireParentDirExists !== false
    try {
      assertPrivateDir(parentDir, uid, 'localSocketPath parent directory', false)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (requireExists || code !== 'ENOENT') throw err
    }
    localSocketPath = resolved
  }

  const result: { localPort?: number; localSocketPath?: string } = {}
  if (localPort !== undefined) result.localPort = localPort
  if (localSocketPath !== undefined) result.localSocketPath = localSocketPath
  return result
}

export async function startPrimaryAndLocalServers(
  baseOptions: Omit<
    RemoteServerOptions,
    'host' | 'port' | 'socketPath' | 'trustProxy' | 'allowedOrigins' | 'cfAccess'
  >,
  primarySpec: {
    readonly bind: DaemonBindSpec
    readonly trustProxy: boolean
    readonly allowedOrigins: readonly string[]
    readonly cfAccess?: RemoteServerOptions['cfAccess']
  },
  resolved: ResolvedLocalListeners
): Promise<{
  readonly server: RunningRemoteServer
  readonly localPort?: number
  readonly localSocketPath?: string
}> {
  const primary = await startRemoteServer({
    ...baseOptions,
    port: primarySpec.bind.kind === 'tcp' ? primarySpec.bind.port : 0,
    host: primarySpec.bind.kind === 'tcp' ? primarySpec.bind.host : undefined,
    socketPath: primarySpec.bind.kind === 'unix' ? primarySpec.bind.socketPath : undefined,
    allowedOrigins: primarySpec.allowedOrigins,
    trustProxy: primarySpec.trustProxy,
    cfAccess: primarySpec.cfAccess,
  })
  let local: StartedLocalListeners
  try {
    local = await startLocalListeners(
      baseOptions,
      resolved,
      primary.port,
      primarySpec.bind.kind === 'tcp'
    )
  } catch (error) {
    await primary.stop().catch(() => undefined)
    throw error
  }
  const stop = async (): Promise<void> => {
    const errors: unknown[] = []
    try {
      await local.stop()
    } catch (err) {
      errors.push(err)
    }
    try {
      await primary.stop()
    } catch (err) {
      errors.push(err)
    }
    if (errors.length > 0) throw errors[0]
  }
  const out: {
    server: RunningRemoteServer
    localPort?: number
    localSocketPath?: string
  } = { server: { port: primary.port, socketPath: primary.socketPath, stop } }
  if (local.localPort !== undefined) out.localPort = local.localPort
  if (local.localSocketPath !== undefined) out.localSocketPath = local.localSocketPath
  return out
}

export async function startLocalListeners(
  baseOptions: Omit<
    RemoteServerOptions,
    'host' | 'port' | 'socketPath' | 'trustProxy' | 'allowedOrigins' | 'cfAccess'
  >,
  resolved: ResolvedLocalListeners,
  primaryActualPort: number,
  primaryIsTcp: boolean
): Promise<StartedLocalListeners> {
  const servers: RunningRemoteServer[] = []
  let boundLocalPort: number | undefined
  let boundLocalSocket: string | undefined

  const stopAll = async (): Promise<void> => {
    const errors: unknown[] = []
    for (const srv of [...servers].reverse()) {
      try {
        await srv.stop()
      } catch (err) {
        errors.push(err)
      }
    }
    if (errors.length > 0) throw errors[0]
  }

  try {
    if (resolved.localPort !== undefined) {
      if (primaryIsTcp && resolved.localPort > 0 && resolved.localPort === primaryActualPort) {
        throw new Error(
          `localPort (${resolved.localPort}) collides with active primary port (${primaryActualPort})`
        )
      }
      const tcpLocal = await startRemoteServer({
        ...baseOptions,
        host: '127.0.0.1',
        port: resolved.localPort,
        socketPath: undefined,
        trustProxy: false,
        allowedOrigins: [],
        cfAccess: undefined,
      })
      servers.push(tcpLocal)
      if (primaryIsTcp && tcpLocal.port === primaryActualPort) {
        throw new Error(
          `localPort (${tcpLocal.port}) collides with active primary port (${primaryActualPort})`
        )
      }
      boundLocalPort = tcpLocal.port
    }

    if (resolved.localSocketPath !== undefined) {
      const unixLocal = await startRemoteServer({
        ...baseOptions,
        host: undefined,
        port: 0,
        socketPath: resolved.localSocketPath,
        trustProxy: false,
        allowedOrigins: [],
        cfAccess: undefined,
      })
      servers.push(unixLocal)
      boundLocalSocket = unixLocal.socketPath ?? resolved.localSocketPath
    }
  } catch (error) {
    await stopAll().catch(() => undefined)
    throw error
  }

  const started: {
    servers: readonly RunningRemoteServer[]
    localPort?: number
    localSocketPath?: string
    stop(): Promise<void>
  } = { servers, stop: stopAll }
  if (boundLocalPort !== undefined) started.localPort = boundLocalPort
  if (boundLocalSocket !== undefined) started.localSocketPath = boundLocalSocket
  return started
}
