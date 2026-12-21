import * as os from 'node:os'
import * as pty from '@lydell/node-pty'
import {
  buildShellLaunchConfig,
  pickDefaultShell,
  type ShellLaunchConfig,
} from '../electron/services/ptyShellIntegration'

export interface ManagedPty {
  write(data: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  kill(): void
  onData(listener: (data: string) => void): () => void
  onExit(listener: (code: number) => void): () => void
}

export interface SpawnDaemonPtyOptions {
  readonly cwd: string
  readonly cols: number
  readonly rows: number
}

export function clampPtyDim(value: number, max: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(1, Math.min(max, Math.floor(value)))
}

/**
 * Spawns one local interactive shell PTY for the standalone daemon without any
 * Electron dependency. Reuses `ptyShellIntegration` + `scrubPtyEnv` so `OPENPI_*`
 * and `CREDENTIALS_DIRECTORY` are stripped from the spawned shell environment.
 */
export function spawnDaemonPty(options: SpawnDaemonPtyOptions): ManagedPty {
  const shell = pickDefaultShell()
  const cwd = options.cwd || os.homedir()
  let launch: ShellLaunchConfig
  try {
    launch = buildShellLaunchConfig(shell, cwd)
  } catch (err) {
    throw new Error(
      `Terminal shell not found: ${shell}. ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`
    )
  }

  const proc = pty.spawn(launch.shell, launch.args, {
    name: 'xterm-256color',
    cols: clampPtyDim(options.cols, 500),
    rows: clampPtyDim(options.rows, 500),
    cwd,
    env: launch.env,
  })

  let closed = false
  return {
    write(data: string): void {
      if (closed) return
      try {
        proc.write(data)
      } catch {
        // PTY may have exited concurrently.
      }
    },
    resize(cols: number, rows: number): void {
      if (closed) return
      try {
        proc.resize(clampPtyDim(cols, 500), clampPtyDim(rows, 500))
      } catch {
        // Ignore transient resize failures during close.
      }
    },
    pause(): void {
      if (closed) return
      try {
        proc.pause()
      } catch {
        // Ignore if already closed.
      }
    },
    resume(): void {
      if (closed) return
      try {
        proc.resume()
      } catch {
        // Ignore if already closed.
      }
    },
    kill(): void {
      if (closed) return
      closed = true
      try {
        proc.kill()
      } catch {
        // Process already exited.
      }
    },
    onData(listener: (data: string) => void): () => void {
      const disposable = proc.onData(listener)
      return () => disposable.dispose()
    },
    onExit(listener: (code: number) => void): () => void {
      const disposable = proc.onExit(({ exitCode }) => {
        closed = true
        listener(exitCode)
      })
      return () => disposable.dispose()
    },
  }
}
