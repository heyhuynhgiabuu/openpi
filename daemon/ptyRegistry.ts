import { randomUUID } from 'node:crypto'
import {
  PTY_EXIT_RETAIN_MS,
  PTY_MAX_GLOBAL_SESSIONS,
  PTY_MAX_RETAINED_SESSIONS,
  PtyLimitError,
  type PtyAttachment,
  type PtyBroker,
  type PtyCreateOptions,
  type PtyInfo,
} from './ptyHostProtocol'
import { clampPtyDim, spawnDaemonPty, type ManagedPty } from './ptyManager'
import { PtyRingBuffer } from './ptyRingBuffer'

interface HostedPtyEntry {
  readonly id: string
  readonly cwd: string
  cols: number
  rows: number
  readonly createdAt: number
  alive: boolean
  exitCode: number | null
  exitedAt: number | null
  readonly buffer: PtyRingBuffer
  readonly dataListeners: Set<(data: string) => void>
  readonly exitListeners: Set<(code: number) => void>
  readonly activeAttachments: Set<symbol>
  readonly pausedAttachments: Set<symbol>
  isPaused: boolean
  proc: ManagedPty | null
  stopData: (() => void) | null
  stopExit: (() => void) | null
  pruneTimer: NodeJS.Timeout | null
}

export interface PtyRegistry extends PtyBroker {
  liveCount(): number
  killAll(): void
}

function toPtyInfo(entry: HostedPtyEntry): PtyInfo {
  return {
    id: entry.id,
    cwd: entry.cwd,
    cols: entry.cols,
    rows: entry.rows,
    createdAt: entry.createdAt,
    alive: entry.alive,
    exitCode: entry.exitCode,
  }
}

/**
 * Shared in-memory PTY session registry used inside both the detached `pty-host` process
 * and the Windows/unit-test local fallback broker. Scrollback lives solely in RAM.
 */
export function createLocalPtyBroker(
  spawnPty: typeof spawnDaemonPty = spawnDaemonPty,
  options?: {
    readonly retainMs?: number
    readonly maxGlobal?: number
    readonly onLiveCountChange?: (liveCount: number) => void
  }
): PtyRegistry {
  const entries = new Map<string, HostedPtyEntry>()
  const retainMs = options?.retainMs ?? PTY_EXIT_RETAIN_MS
  const maxGlobal = options?.maxGlobal ?? PTY_MAX_GLOBAL_SESSIONS
  const notifyLiveCount = (): void => options?.onLiveCountChange?.(liveCount())

  const removeEntry = (id: string): void => {
    const entry = entries.get(id)
    if (!entry) return
    if (entry.pruneTimer) {
      clearTimeout(entry.pruneTimer)
      entry.pruneTimer = null
    }
    entry.stopData?.()
    entry.stopData = null
    entry.stopExit?.()
    entry.stopExit = null
    entries.delete(id)
  }

  const pruneExited = (): void => {
    const now = Date.now()
    for (const [id, entry] of [...entries]) {
      if (!entry.alive && entry.exitedAt !== null && now - entry.exitedAt >= retainMs) {
        removeEntry(id)
      }
    }
    const dead = [...entries.values()]
      .filter((e) => !e.alive)
      .sort((a, b) => (a.exitedAt ?? 0) - (b.exitedAt ?? 0))
    const excess = dead.length - PTY_MAX_RETAINED_SESSIONS
    for (let i = 0; i < excess; i += 1) {
      const target = dead[i]
      if (target) removeEntry(target.id)
    }
  }

  const liveCount = (): number => {
    let count = 0
    for (const entry of entries.values()) {
      if (entry.alive) count += 1
    }
    return count
  }

  return {
    liveCount,

    async list(): Promise<PtyInfo[]> {
      pruneExited()
      return [...entries.values()].map(toPtyInfo)
    },

    async create(createOpts: PtyCreateOptions): Promise<PtyInfo> {
      pruneExited()
      if (liveCount() >= maxGlobal) {
        throw new PtyLimitError()
      }
      const id = randomUUID()
      const cols = clampPtyDim(createOpts.cols, 500)
      const rows = clampPtyDim(createOpts.rows, 500)
      const proc = spawnPty({ cwd: createOpts.cwd, cols, rows })
      const entry: HostedPtyEntry = {
        id,
        cwd: createOpts.cwd,
        cols,
        rows,
        createdAt: Date.now(),
        alive: true,
        exitCode: null,
        exitedAt: null,
        buffer: new PtyRingBuffer(),
        dataListeners: new Set(),
        exitListeners: new Set(),
        activeAttachments: new Set(),
        pausedAttachments: new Set(),
        isPaused: false,
        proc,
        stopData: null,
        stopExit: null,
        pruneTimer: null,
      }
      entry.stopData = proc.onData((data) => {
        entry.buffer.push(data)
        for (const listener of [...entry.dataListeners]) listener(data)
      })
      entry.stopExit = proc.onExit((code) => {
        if (!entry.alive) return
        entry.alive = false
        entry.exitCode = code
        entry.exitedAt = Date.now()
        entry.proc = null
        entry.stopData?.()
        entry.stopData = null
        entry.stopExit?.()
        entry.stopExit = null
        for (const listener of [...entry.exitListeners]) listener(code)
        notifyLiveCount()
        entry.pruneTimer = setTimeout(() => removeEntry(id), retainMs)
        entry.pruneTimer.unref()
        pruneExited()
      })
      entries.set(id, entry)
      notifyLiveCount()
      return toPtyInfo(entry)
    },

    async attach(ptyId: string): Promise<PtyAttachment | null> {
      pruneExited()
      const entry = entries.get(ptyId)
      if (!entry) return null
      const ownData = new Set<(data: string) => void>()
      const ownExit = new Set<(code: number) => void>()
      const preSubBuffer = new PtyRingBuffer()
      let liveAlive = entry.alive
      let liveExitCode = entry.exitCode
      let detached = false
      const internalData = (data: string): void => {
        if (detached) return
        if (ownData.size === 0) preSubBuffer.push(data)
        else for (const listener of [...ownData]) listener(data)
      }
      const internalExit = (code: number): void => {
        if (detached) return
        liveAlive = false
        liveExitCode = code
        for (const listener of [...ownExit]) listener(code)
      }
      const tok = Symbol()
      entry.activeAttachments.add(tok)
      entry.dataListeners.add(internalData)
      entry.exitListeners.add(internalExit)
      const syncPauseState = (): void => {
        if (!entry.alive || !entry.proc) return
        const shouldPause =
          entry.activeAttachments.size > 0 &&
          entry.pausedAttachments.size === entry.activeAttachments.size
        if (shouldPause === entry.isPaused) return
        entry.isPaused = shouldPause
        if (shouldPause) entry.proc.pause()
        else entry.proc.resume()
      }
      syncPauseState()
      return {
        ptyId: entry.id,
        scrollback: entry.buffer.snapshot(),
        get alive(): boolean {
          return liveAlive
        },
        get exitCode(): number | null {
          return liveExitCode
        },
        write: (data) => !detached && entry.alive && entry.proc?.write(data),
        resize: (cols, rows) => {
          if (detached || !entry.alive) return
          entry.cols = clampPtyDim(cols, 500)
          entry.rows = clampPtyDim(rows, 500)
          entry.proc?.resize(entry.cols, entry.rows)
        },
        pause: () =>
          !detached && entry.alive && (entry.pausedAttachments.add(tok), syncPauseState()),
        resume: () =>
          !detached && entry.alive && (entry.pausedAttachments.delete(tok), syncPauseState()),
        onData(listener) {
          if (detached) return () => undefined
          if (preSubBuffer.byteLength() > 0) {
            const buffered = preSubBuffer.snapshot()
            preSubBuffer.clear()
            listener(buffered)
          }
          if (!detached) ownData.add(listener)
          return () => void ownData.delete(listener)
        },
        onExit: (listener) =>
          detached ? () => undefined : (ownExit.add(listener), () => void ownExit.delete(listener)),
        detach() {
          if (detached) return
          detached = true
          entry.activeAttachments.delete(tok)
          entry.pausedAttachments.delete(tok)
          syncPauseState()
          entry.dataListeners.delete(internalData)
          entry.exitListeners.delete(internalExit)
          preSubBuffer.clear()
          ownData.clear()
          ownExit.clear()
        },
      }
    },

    async kill(ptyId: string): Promise<boolean> {
      const entry = entries.get(ptyId)
      if (!entry) return false
      const proc = entry.proc
      if (proc && entry.alive) {
        entry.alive = false
        entry.exitCode = -1
        entry.exitedAt = Date.now()
        entry.proc = null
        entry.stopData?.()
        entry.stopData = null
        entry.stopExit?.()
        entry.stopExit = null
        proc.kill()
        for (const listener of [...entry.exitListeners]) listener(-1)
      }
      removeEntry(ptyId)
      notifyLiveCount()
      return true
    },

    killAll(): void {
      for (const id of [...entries.keys()]) {
        const entry = entries.get(id)
        if (!entry) continue
        if (entry.proc && entry.alive) {
          entry.alive = false
          entry.proc.kill()
          entry.proc = null
        }
        removeEntry(id)
      }
      notifyLiveCount()
    },

    async disconnect(): Promise<void> {
      // Local in-process broker does not spawn a separate child process; caller uses killAll().
    },
  }
}
