/**
 * PTY host — Electron main process only.
 * Manages local node-pty and remote SSH terminal sessions; forwards data/exit events to renderer.
 * Renderer never has direct PTY or node access.
 */
import * as os from 'node:os'
import * as pty from '@lydell/node-pty'
import type { WebContents } from 'electron'
import { IPC } from '../../src/lib/ipc'
import {
  buildShellLaunchConfig,
  pickDefaultShell,
  type ShellLaunchConfig,
} from './ptyShellIntegration'

export { buildShellLaunchConfig }

export interface RemotePtySession {
  write(data: string): void
  resize(cols: number, rows: number): void
  close(): void
  readonly exited: Promise<number>
}

interface PtyEntry {
  id: string
  cwd: string
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export class PtyHost {
  private entries = new Map<string, PtyEntry>()
  private pendingOpens = new Set<string>()
  private pendingClose = new Set<string>()
  private closeEpoch = 0
  private sender: WebContents | null = null
  private nextId = 1

  setSender(webContents: WebContents): void {
    this.sender = webContents
  }

  private send(channel: string, ...args: unknown[]): void {
    if (this.sender && !this.sender.isDestroyed()) {
      this.sender.send(channel, ...args)
    }
  }

  create(cwd: string, cols: number, rows: number): string {
    const id = `pty-${this.nextId++}`
    const shell = pickDefaultShell()
    const workingDirectory = cwd || os.homedir()
    let launch: ShellLaunchConfig
    try {
      launch = buildShellLaunchConfig(shell, workingDirectory)
    } catch (err) {
      throw new Error(
        `Terminal shell not found: ${shell}. ` +
          `On Windows, install PowerShell or set the OPENPI_SHELL environment variable. ` +
          `Original error: ${(err as Error).message}`
      )
    }

    const p = pty.spawn(launch.shell, launch.args, {
      name: 'xterm-256color',
      cols: Math.max(1, cols),
      rows: Math.max(1, rows),
      cwd: workingDirectory,
      env: launch.env,
    })

    p.onData((data: string) => {
      this.send(IPC.PTY_DATA, { id, data })
    })

    p.onExit(({ exitCode }: { exitCode: number }) => {
      this.entries.delete(id)
      this.send(IPC.PTY_EXIT, { id, code: exitCode })
    })

    this.entries.set(id, {
      id,
      cwd: workingDirectory,
      write: (data) => p.write(data),
      resize: (c, r) => p.resize(c, r),
      kill: () => p.kill(),
    })
    return id
  }

  async createRemote(
    cwd: string,
    open: (onData: (data: string) => void) => Promise<RemotePtySession>
  ): Promise<string> {
    const id = `pty-${this.nextId++}`
    const epoch = this.closeEpoch
    this.pendingOpens.add(id)
    let ready = false
    let explicitClose = false
    let exitEmitted = false
    let pendingExitCode: number | null = null
    const buffered: string[] = []

    let session: RemotePtySession
    try {
      session = await open((data) => {
        if (explicitClose) return
        if (!ready) {
          buffered.push(data)
        } else {
          this.send(IPC.PTY_DATA, { id, data })
        }
      })
    } finally {
      this.pendingOpens.delete(id)
    }

    const cancelledWhileOpening = this.pendingClose.delete(id) || epoch !== this.closeEpoch
    if (cancelledWhileOpening) {
      explicitClose = true
      try {
        session.close()
      } catch {
        /* ignore */
      }
      void session.exited.catch(() => undefined)
      return id
    }

    this.entries.set(id, {
      id,
      cwd,
      write: (data) => session.write(data),
      resize: (c, r) => session.resize(c, r),
      kill: () => {
        explicitClose = true
        session.close()
      },
    })

    const onExited = (code: number) => {
      if (explicitClose || exitEmitted) return
      this.entries.delete(id)
      if (!ready) {
        pendingExitCode = code
        return
      }
      exitEmitted = true
      this.send(IPC.PTY_EXIT, { id, code })
    }
    void session.exited.then(
      (code) => onExited(code),
      () => onExited(-1)
    )

    // Flush early chunks on a macrotask so the IPC.PTY_CREATE reply reaches TerminalPane before
    // PTY_DATA / PTY_EXIT frames (TerminalPane subscribes inside its create().then() handler).
    setTimeout(() => {
      if (explicitClose) return
      ready = true
      for (const chunk of buffered) {
        this.send(IPC.PTY_DATA, { id, data: chunk })
      }
      buffered.length = 0
      if (pendingExitCode !== null && !exitEmitted) {
        exitEmitted = true
        this.send(IPC.PTY_EXIT, { id, code: pendingExitCode })
      }
    }, 0)

    return id
  }

  write(id: string, data: string): void {
    this.entries.get(id)?.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.entries.get(id)
    if (!entry) return
    try {
      entry.resize(Math.max(1, cols), Math.max(1, rows))
    } catch {
      // PTY may be closing; ignore
    }
  }

  close(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) {
      if (this.pendingOpens.has(id)) this.pendingClose.add(id)
      return
    }
    this.entries.delete(id)
    try {
      entry.kill()
    } catch {
      /* ignore */
    }
  }

  closeAll(): void {
    this.closeEpoch += 1
    this.pendingClose.clear()
    for (const entry of this.entries.values()) {
      try {
        entry.kill()
      } catch {
        /* ignore */
      }
    }
    this.entries.clear()
  }
}

export const ptyHost = new PtyHost()
