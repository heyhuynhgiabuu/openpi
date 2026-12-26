import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Context } from '@earendil-works/chord/context'
import { defineDoc } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { isWindowsRemotePath } from '../../git/remotePath'
import {
  acceptHostKey,
  type Connection,
  detectPlatform,
  forgetHostKey,
  HostKeyChangedError,
  HostKeyUnknownError,
  openTerminal,
  packagedDaemon,
  RemoteExecutionEnv,
  scanHostKey,
  sshConnection,
  type RemotePlatform,
  type SshConnectOptions,
} from '@earendil-works/pi-env'
import type { EgressProxyHandle } from '../../services/egressProxy'
import { createDurableExecutionEnv, type DurableExecutionEnvHandle } from './executionEnv'
import type { GondolinVmPool } from './gondolinPool'

export {
  acceptHostKey,
  detectPlatform,
  forgetHostKey,
  HostKeyChangedError,
  HostKeyUnknownError,
  scanHostKey,
  type ExecutionEnv,
  type RemotePlatform,
  type SshConnectOptions,
}

export type WorkspaceEnvState =
  | { kind: 'local' }
  | { kind: 'remote'; targetId: string; remoteCwd: string; workspaceKey: string }
  | { kind: 'gondolin' }

export type WorkspaceEnvDocState = {
  env: WorkspaceEnvState
}

/** Persisted per-conversation execution environment binding (survives restarts & forks). */
export const WorkspaceEnvDoc = defineDoc<WorkspaceEnvDocState>({
  kind: 'coca.workspace.env',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({ env: { kind: 'local' } }),
  checkpointWhen: () => false,
})

export interface RemoteTerminalSession {
  write(data: string): void
  resize(cols: number, rows: number): void
  close(): void
  readonly exited: Promise<number>
}

export interface OpenRemoteTerminalOptions {
  cwd: string
  cols: number
  rows: number
  onData: (text: string) => void
}

export async function canonicalizeRemoteEnvPath(
  remoteEnv: ExecutionEnv,
  remoteCwd: string,
  remotePath: string,
  ctx: Context
): Promise<string | null> {
  const direct = await remoteEnv.canonicalPath(remotePath, ctx)
  if (direct.ok) return direct.value
  if (direct.error.code !== 'not_found') return null
  const isWin = isWindowsRemotePath(remotePath) || isWindowsRemotePath(remoteCwd)
  const pathMod = isWin ? path.win32 : path.posix
  const missing: string[] = []
  let cursor = isWin ? remotePath.replace(/\//g, '\\') : remotePath
  for (let hops = 0; hops < 64; hops += 1) {
    const parent = pathMod.dirname(cursor)
    if (!parent || parent === cursor) return null
    missing.unshift(pathMod.basename(cursor))
    cursor = parent
    const res = await remoteEnv.canonicalPath(cursor, ctx)
    if (res.ok) {
      const joined = pathMod.join(res.value, ...missing)
      return isWin ? joined.replace(/\\/g, '/') : joined
    }
    if (res.error.code !== 'not_found') return null
  }
  return null
}

export interface MultiExecutionEnvOptions {
  defaultCwd: string
  useLocalDaemon?: boolean
  /** OS filesystem sandbox mode for local agent shell commands (default `'auto'`; `'off'` is test-only). */
  sandbox?: 'auto' | 'off'
  /** Optional Phase 2C local HTTP/CONNECT egress proxy handle. */
  egressProxy?: EgressProxyHandle
  /** Optional Phase 3b Gondolin micro-VM pool for opt-in `gondolin` conversations. */
  gondolinPool?: GondolinVmPool
  resolveSshTarget?: (targetId: string) => Promise<SshConnectOptions | null>
  resolveRemoteBinary?: (
    remote: Pick<RemotePlatform, 'platform' | 'arch'>,
    defaultPackagedPath: string
  ) => string
  /** Optional DI seam for deterministic tests without spawning real SSH processes. */
  createRemoteEnv?: (targetId: string, remoteCwd: string) => Promise<ExecutionEnv>
  /** Optional DI seam for deterministic remote terminal tests without spawning real SSH. */
  openRemoteTerminal?: (
    targetId: string,
    options: OpenRemoteTerminalOptions
  ) => Promise<RemoteTerminalSession>
  onWarning?: (message: string) => void
}

export interface MultiExecutionEnvManager {
  envForLocal(cwd?: string): ExecutionEnv
  envForRemote(targetId: string, remoteCwd: string): Promise<ExecutionEnv>
  openRemoteTerminal(
    targetId: string,
    options: OpenRemoteTerminalOptions
  ): Promise<RemoteTerminalSession>
  evictTarget(targetId: string): void
  close(): Promise<void>
}

interface PooledSshConnection {
  connection: Connection
  hostKeyAlias: string
}

/** Decode streaming UTF-8 bytes from `pi-env` `openTerminal` into a `RemoteTerminalSession`. */
export async function openStreamingRemoteTerminal(
  opener: (onBytes: (bytes: Uint8Array) => void) => Promise<RemoteTerminalSession>,
  onData: (text: string) => void
): Promise<RemoteTerminalSession> {
  const decoder = new StringDecoder('utf8')
  const terminal = await opener((bytes) => {
    const text = decoder.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    if (text.length > 0) onData(text)
  })
  const exited = terminal.exited.then(
    (code) => {
      const tail = decoder.end()
      if (tail.length > 0) onData(tail)
      return code
    },
    (err) => {
      const tail = decoder.end()
      if (tail.length > 0) onData(tail)
      throw err
    }
  )
  return {
    write: (data) => terminal.write(data),
    resize: (cols, rows) => terminal.resize(Math.max(1, cols), Math.max(1, rows)),
    close: () => terminal.close(),
    exited,
  }
}

export function createMultiExecutionEnvManager(
  options: MultiExecutionEnvOptions
): MultiExecutionEnvManager {
  const localEnv: DurableExecutionEnvHandle = createDurableExecutionEnv({
    cwd: options.defaultCwd,
    useLocalDaemon: options.useLocalDaemon,
    onWarning: options.onWarning,
  })
  const sshPool = new Map<string, PooledSshConnection>()
  const sshPoolPending = new Map<string, Promise<PooledSshConnection>>()
  let closed = false

  async function createSshPoolEntry(targetId: string): Promise<PooledSshConnection> {
    if (!options.resolveSshTarget) {
      throw new Error(`SSH remote target "${targetId}" cannot be resolved (no target resolver)`)
    }
    const target = await options.resolveSshTarget(targetId)
    if (!target) {
      throw new Error(`SSH remote target "${targetId}" is not configured or was deleted`)
    }
    const resolveRemoteBinary = options.resolveRemoteBinary
    const binary =
      target.binary ??
      (resolveRemoteBinary
        ? (remote: RemotePlatform) => resolveRemoteBinary(remote, packagedDaemon(remote))
        : undefined)
    const sshOptions: SshConnectOptions = { ...target }
    if (binary !== undefined) sshOptions.binary = binary
    let getRemote: (() => RemotePlatform | undefined) | undefined
    if (options.onWarning) {
      const onWarning = options.onWarning
      const targetOnLog = target.onLog
      sshOptions.onLog = (text) => {
        // sshConnection logs remote.warnings via onLog before remote() becomes defined.
        if (!getRemote?.()) onWarning(text)
        targetOnLog?.(text)
      }
    }
    const lazy = sshConnection(sshOptions)
    getRemote = lazy.remote
    return { connection: lazy.connection, hostKeyAlias: target.hostKeyAlias }
  }

  async function getOrCreateSshPool(targetId: string): Promise<PooledSshConnection> {
    if (closed) throw new Error('Execution environment manager is closed')
    const existing = sshPool.get(targetId)
    if (existing) return existing
    const pending = sshPoolPending.get(targetId)
    if (pending) return pending
    const promise = createSshPoolEntry(targetId).then(
      async (entry) => {
        if (!closed && sshPoolPending.get(targetId) === promise) {
          sshPoolPending.delete(targetId)
          sshPool.set(targetId, entry)
          return entry
        }
        await entry.connection.close().catch(() => undefined)
        throw new Error(`SSH remote target "${targetId}" was evicted while connecting`)
      },
      (err) => {
        if (sshPoolPending.get(targetId) === promise) sshPoolPending.delete(targetId)
        throw err
      }
    )
    sshPoolPending.set(targetId, promise)
    return promise
  }

  return {
    envForLocal(cwd?: string): ExecutionEnv {
      return localEnv.envForCwd(cwd)
    },

    async envForRemote(targetId: string, remoteCwd: string): Promise<ExecutionEnv> {
      if (options.createRemoteEnv) {
        return options.createRemoteEnv(targetId, remoteCwd)
      }
      const pooled = await getOrCreateSshPool(targetId)
      return new RemoteExecutionEnv({
        connection: pooled.connection,
        id: `pi-env:${pooled.hostKeyAlias}`,
        cwd: remoteCwd,
      })
    },

    async openRemoteTerminal(
      targetId: string,
      termOptions: OpenRemoteTerminalOptions
    ): Promise<RemoteTerminalSession> {
      if (options.openRemoteTerminal) {
        return options.openRemoteTerminal(targetId, termOptions)
      }
      const pooled = await getOrCreateSshPool(targetId)
      return openStreamingRemoteTerminal(
        (onBytes) =>
          openTerminal(pooled.connection, {
            cwd: termOptions.cwd,
            cols: Math.max(1, termOptions.cols),
            rows: Math.max(1, termOptions.rows),
            env: {
              TERM: 'xterm-256color',
              COLORTERM: 'truecolor',
              COCA_TERMINAL: '1',
            },
            onData: onBytes,
          }),
        termOptions.onData
      )
    },

    evictTarget(targetId: string): void {
      sshPoolPending.delete(targetId)
      const entry = sshPool.get(targetId)
      if (!entry) return
      sshPool.delete(targetId)
      void entry.connection.close().catch(() => undefined)
    },

    async close(): Promise<void> {
      closed = true
      const pending = [...sshPoolPending.values()]
      sshPoolPending.clear()
      const entries = [...sshPool.values()]
      sshPool.clear()
      await Promise.allSettled([...pending, ...entries.map((entry) => entry.connection.close())])
      await localEnv.close()
    },
  }
}
