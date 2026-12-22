import { existsSync } from 'node:fs'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import {
  acceptHostKey,
  Connection,
  forgetHostKey,
  localDaemon,
  LocalExecutionEnv,
  RemoteExecutionEnv,
  scanHostKey,
  sshConnection,
  type SshTarget,
} from '@earendil-works/pi-env'

export { acceptHostKey, forgetHostKey, scanHostKey, type SshTarget }

export interface DurableExecutionEnvOptions {
  /** Default workspace working directory. */
  cwd: string
  /** Optional SSH remote target; when set, runs tools via `RemoteExecutionEnv`. */
  remote?: SshTarget
  /**
   * Use the local `@earendil-works/pi-env` Rust daemon (`LocalExecutionEnv`) for fast `.gitignore`-aware
   * `listFiles`. Falls back cleanly to `NodeExecutionEnv` if the daemon binary is missing.
   */
  useLocalDaemon?: boolean
  /** Optional override for the local daemon binary path (tests). */
  daemonPath?: string
  /** Warning callback when falling back from `LocalExecutionEnv` to `NodeExecutionEnv`. */
  onWarning?: (message: string) => void
}

export interface DurableExecutionEnvHandle {
  /** Return an `ExecutionEnv` scoped to `targetCwd` (defaults to `options.cwd`). */
  envForCwd(targetCwd?: string): ExecutionEnv
  /** True when backed by `RemoteExecutionEnv`, `false` for local execution. */
  readonly isRemote: boolean
  /** Tear down any owned `pi-env` daemon or SSH connection. */
  close(): Promise<void>
}

/**
 * Create the confined `@earendil-works/pi-env` execution environment manager for a durable harness.
 * Lazily starts a single shared local daemon `Connection` (or lazy `sshConnection`) and guarantees
 * clean teardown on `close()`.
 */
export function createDurableExecutionEnv(
  options: DurableExecutionEnvOptions
): DurableExecutionEnvHandle {
  if (options.remote) {
    const remote = options.remote
    const lazy = sshConnection(remote)
    return {
      isRemote: true,
      envForCwd(targetCwd?: string): ExecutionEnv {
        return new RemoteExecutionEnv({
          connection: lazy.connection,
          id: `pi-env:${remote.hostKeyAlias}`,
          cwd: targetCwd ?? options.cwd,
        })
      },
      async close(): Promise<void> {
        try {
          await lazy.connection.close()
        } catch {
          // ignore close errors on lazy SSH connections
        }
      },
    }
  }

  let sharedLocalConnection: Connection | undefined
  let localDaemonDisabled = options.useLocalDaemon === false

  function getLocalConnection(): Connection | undefined {
    if (localDaemonDisabled) return undefined
    if (sharedLocalConnection) return sharedLocalConnection
    try {
      const binary = options.daemonPath ?? localDaemon()
      if (!existsSync(binary)) {
        localDaemonDisabled = true
        options.onWarning?.(
          `pi-env local daemon not found at ${binary}; falling back to NodeExecutionEnv`
        )
        return undefined
      }
      sharedLocalConnection = new Connection({ command: [binary] })
      return sharedLocalConnection
    } catch (error) {
      localDaemonDisabled = true
      options.onWarning?.(
        `pi-env local daemon unavailable (${error instanceof Error ? error.message : String(error)}); falling back to NodeExecutionEnv`
      )
      return undefined
    }
  }

  return {
    isRemote: false,
    envForCwd(targetCwd?: string): ExecutionEnv {
      const resolvedCwd = targetCwd ?? options.cwd
      const connection = getLocalConnection()
      if (connection) {
        return new LocalExecutionEnv({ cwd: resolvedCwd, connection })
      }
      return new NodeExecutionEnv({ cwd: resolvedCwd })
    },
    async close(): Promise<void> {
      localDaemonDisabled = true
      const conn = sharedLocalConnection
      sharedLocalConnection = undefined
      if (conn) {
        try {
          await conn.close()
        } catch {
          // ignore close errors during teardown
        }
      }
    },
  }
}
