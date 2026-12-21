import {
  copyTruncateLogIfOversized,
  isStdioAttachedToLogFile,
  type LogRotationOptions,
} from './logRotation'

export const DEFAULT_CHECK_BYTE_INTERVAL = 256 * 1024
export const DEFAULT_CHECK_TIME_INTERVAL_MS = 60_000

export interface WritableStreamLike {
  write: typeof process.stdout.write
}

export interface LogRotationObserverOptions extends LogRotationOptions {
  readonly checkByteInterval?: number
  readonly checkTimeIntervalMs?: number
  readonly stdout?: WritableStreamLike
  readonly stderr?: WritableStreamLike
  readonly now?: () => number
  readonly skipFdCheck?: boolean
}

export interface LogRotationObserverHandle {
  dispose(): void
  waitForIdle(): Promise<void>
}

function byteLengthOfChunk(chunk: unknown, encodingOrCb: unknown): number {
  if (typeof chunk === 'string') {
    const encoding =
      typeof encodingOrCb === 'string' && Buffer.isEncoding(encodingOrCb) ? encodingOrCb : 'utf8'
    return Buffer.byteLength(chunk, encoding)
  }
  if (chunk instanceof Uint8Array) return chunk.byteLength
  return 0
}

/** Pass-through byte/time observer on stdout/stderr with zero idle timers. */
export function attachLogRotationObserver(
  logPath: string,
  options: LogRotationObserverOptions = {}
): LogRotationObserverHandle {
  const platform = options.platform ?? process.platform
  if (!options.skipFdCheck && !isStdioAttachedToLogFile(logPath, [1, 2], platform)) {
    return { dispose: () => undefined, waitForIdle: async () => undefined }
  }
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr
  const origStdoutWrite = stdout.write
  const origStderrWrite = stderr.write
  const byteInterval = options.checkByteInterval ?? DEFAULT_CHECK_BYTE_INTERVAL
  const timeIntervalMs = options.checkTimeIntervalMs ?? DEFAULT_CHECK_TIME_INTERVAL_MS
  const now = options.now ?? Date.now

  let bytesSinceCheck = 0
  let lastCheckMs = now()
  let rotating = false
  let disposed = false
  let activePromise: Promise<void> | null = null

  const maybeTrigger = (addedBytes: number): void => {
    if (disposed) return
    bytesSinceCheck += addedBytes
    const ts = now()
    if (rotating || (bytesSinceCheck < byteInterval && ts - lastCheckMs < timeIntervalMs)) return
    bytesSinceCheck = 0
    lastCheckMs = ts
    rotating = true
    const run = copyTruncateLogIfOversized(logPath, options)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        rotating = false
        if (activePromise === run) activePromise = null
      })
    activePromise = run
  }

  type WriteFn = typeof process.stdout.write
  const wrapWrite = (stream: WritableStreamLike, original: WriteFn): WriteFn => {
    const bound = original.bind(stream)
    const wrapped = (
      chunk: string | Uint8Array,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void
    ): boolean => {
      const ok =
        typeof encodingOrCb === 'function'
          ? bound(chunk, encodingOrCb)
          : cb !== undefined
            ? bound(chunk, encodingOrCb, cb)
            : encodingOrCb !== undefined
              ? bound(chunk, encodingOrCb)
              : bound(chunk)
      maybeTrigger(byteLengthOfChunk(chunk, encodingOrCb))
      return ok
    }
    // SAFETY: pass-through preserves both `WriteFn` overloads and delegates directly to `bound`.
    return wrapped as WriteFn
  }

  stdout.write = wrapWrite(stdout, origStdoutWrite)
  stderr.write = wrapWrite(stderr, origStderrWrite)

  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      stdout.write = origStdoutWrite
      stderr.write = origStderrWrite
    },
    async waitForIdle(): Promise<void> {
      if (activePromise) await activePromise
    },
  }
}
