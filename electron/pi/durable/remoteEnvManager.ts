import { defineDoc } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import {
  acceptHostKey,
  Connection,
  deployDaemon,
  detectPlatform,
  forgetHostKey,
  HostKeyChangedError,
  HostKeyUnknownError,
  packagedDaemon,
  RemoteExecutionEnv,
  scanHostKey,
  sshArguments,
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

function quotePosix(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`
}

function quotePowerShell(text: string): string {
  return `'${text.replaceAll("'", "''")}'`
}

function remoteLaunchCommand(remote: RemotePlatform, file: string, loginShell: boolean): string {
  if (remote.platform === 'windows') {
    if (remote.shell === 'powershell') return `& ${quotePowerShell(file)}`
    return file.includes(' ') ? `"${file}"` : file
  }
  if (loginShell) return `exec "$SHELL" -lc 'exec "$0" "$@"' ${quotePosix(file)}`
  return quotePosix(file)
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

  async function createSshPoolEntry(targetId: string): Promise<PooledSshConnection> {
    if (!options.resolveSshTarget) {
      throw new Error(`SSH remote target "${targetId}" cannot be resolved (no target resolver)`)
    }
    const target = await options.resolveSshTarget(targetId)
    if (!target) {
      throw new Error(`SSH remote target "${targetId}" is not configured or was deleted`)
    }
    let detected: RemotePlatform | undefined
    const connection = new Connection({
      command: async () => {
        if (!detected) {
          detected = await detectPlatform(target)
          for (const warning of detected.warnings) options.onWarning?.(warning)
        }
        const defaultBin = packagedDaemon(detected)
        const bin =
          target.binary ??
          (options.resolveRemoteBinary
            ? options.resolveRemoteBinary(detected, defaultBin)
            : defaultBin)
        const remoteFile = await deployDaemon(target, detected, bin)
        return [
          target.ssh ?? 'ssh',
          ...sshArguments(target),
          remoteLaunchCommand(detected, remoteFile, target.loginShell === true),
        ]
      },
      onLog: target.onLog,
    })
    return { connection, hostKeyAlias: target.hostKeyAlias }
  }

  async function getOrCreateSshPool(targetId: string): Promise<PooledSshConnection> {
    const existing = sshPool.get(targetId)
    if (existing) return existing
    const pending = sshPoolPending.get(targetId)
    if (pending) return pending
    const promise = createSshPoolEntry(targetId).then(
      (entry) => {
        if (sshPoolPending.get(targetId) === promise) {
          sshPoolPending.delete(targetId)
          sshPool.set(targetId, entry)
        } else {
          try {
            entry.connection.close()
          } catch {
            // Evicted while connecting; discard connection cleanly.
          }
        }
        return entry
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
      try {
        entry.connection.close()
      } catch {
        // ignore close errors on eviction
      }
    },

    async close(): Promise<void> {
      sshPoolPending.clear()
      for (const entry of sshPool.values()) {
        try {
          entry.connection.close()
        } catch {
          // ignore close errors during teardown
        }
      }
      sshPool.clear()
      await localEnv.close()
    },
  }
}
