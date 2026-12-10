import { defineDoc } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import {
  acceptHostKey,
  type Connection,
  detectPlatform,
  forgetHostKey,
  HostKeyChangedError,
  HostKeyUnknownError,
  packagedDaemon,
  RemoteExecutionEnv,
  scanHostKey,
  sshConnection,
  type RemotePlatform,
  type SshConnectOptions,
} from '@earendil-works/pi-env'
import { createDurableExecutionEnv, type DurableExecutionEnvHandle } from './executionEnv'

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

export type WorkspaceEnvDocState = {
  env: WorkspaceEnvState
}

/** Persisted per-conversation execution environment binding (survives restarts & forks). */
export const WorkspaceEnvDoc = defineDoc<WorkspaceEnvDocState>({
  kind: 'openpi.workspace.env',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({ env: { kind: 'local' } }),
  checkpointWhen: () => false,
})

export interface MultiExecutionEnvOptions {
  defaultCwd: string
  useLocalDaemon?: boolean
  resolveSshTarget?: (targetId: string) => Promise<SshConnectOptions | null>
  resolveRemoteBinary?: (
    remote: Pick<RemotePlatform, 'platform' | 'arch'>,
    defaultPackagedPath: string
  ) => string
  /** Optional DI seam for deterministic tests without spawning real SSH processes. */
  createRemoteEnv?: (targetId: string, remoteCwd: string) => Promise<ExecutionEnv>
  onWarning?: (message: string) => void
}

export interface MultiExecutionEnvManager {
  envForLocal(cwd?: string): ExecutionEnv
  envForRemote(targetId: string, remoteCwd: string): Promise<ExecutionEnv>
  evictTarget(targetId: string): void
  close(): Promise<void>
}

interface PooledSshConnection {
  connection: Connection
  hostKeyAlias: string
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
