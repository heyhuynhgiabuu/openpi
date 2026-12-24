import { isCfAccessInvalidResponse, isDeviceUnauthorizedResponse } from './cfAccessResponse'

export interface SseFrame {
  id?: string
  event: string
  data: unknown
}

export type SseStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed'

export const DEFAULT_SSE_SILENCE_TIMEOUT_MS = 30_000

export interface DaemonSseStreamOptions {
  readonly url: string
  readonly getUrl?: () => string
  readonly getToken: () => string | null
  readonly getLastEventId?: () => string | null
  readonly onFrame: (frame: SseFrame) => void
  readonly onStatus?: (status: SseStatus) => void
  readonly onUnauthorized?: () => void
  readonly onCfAccessExpired?: () => void
  readonly fetchImpl?: typeof fetch
  readonly initialBackoffMs?: number
  readonly maxBackoffMs?: number
  readonly silenceTimeoutMs?: number
  readonly enableLifecycleWake?: boolean
}

/** Incremental SSE frame parser tolerant of split chunks, CRLF/LF, `id:`, and keepalive comments. */
export class SseParser {
  private buffer = ''

  push(chunk: string): SseFrame[] {
    this.buffer = (this.buffer + chunk).replace(/\r\n/g, '\n')
    const frames: SseFrame[] = []
    let index = this.buffer.indexOf('\n\n')
    while (index !== -1) {
      const block = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 2)
      const frame = parseBlock(block)
      if (frame) frames.push(frame)
      index = this.buffer.indexOf('\n\n')
    }
    return frames
  }
}

function parseBlock(block: string): SseFrame | null {
  let id: string | undefined
  let event = 'message'
  const dataLines: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) continue
    if (line.startsWith('id:')) {
      const parsedId = line.slice('id:'.length).trimStart()
      if (parsedId.length > 0 && !parsedId.includes('\0')) id = parsedId
      continue
    }
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trimStart()
      continue
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trimStart())
    }
  }
  if (dataLines.length === 0) return null
  try {
    const data: unknown = JSON.parse(dataLines.join('\n'))
    return id !== undefined ? { id, event, data } : { event, data }
  } catch {
    return null
  }
}

/**
 * Pure fetch-streaming SSE client with raw-chunk silence watchdog and wake recovery.
 * Stops retrying on `401` (calling `onUnauthorized`) and `404` (emitting `not_found`).
 */
export function openDaemonSseStream(options: DaemonSseStreamOptions): () => void {
  const fetchFn: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const initialBackoffMs = options.initialBackoffMs ?? 1000
  const maxBackoffMs = options.maxBackoffMs ?? 15_000
  const silenceTimeoutMs = options.silenceTimeoutMs ?? DEFAULT_SSE_SILENCE_TIMEOUT_MS
  let closed = false
  let controller: AbortController | null = null
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let wakeSleep: (() => void) | null = null
  let backoffMs = initialBackoffMs
  let status: SseStatus | null = null
  let lastChunkAt = 0

  const abortAttempt = (): void => {
    controller?.abort()
    void activeReader?.cancel().catch(() => undefined)
  }

  const report = (next: SseStatus): void => {
    if (status === next) return
    status = next
    options.onStatus?.(next)
  }

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (closed) {
        resolve()
        return
      }
      const finish = () => {
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        if (wakeSleep === finish) wakeSleep = null
        resolve()
      }
      wakeSleep = finish
      reconnectTimer = setTimeout(finish, ms)
    })

  const wakeNow = (forceAbortIfStale: boolean): void => {
    if (closed) return
    backoffMs = initialBackoffMs
    if (wakeSleep) {
      wakeSleep()
      return
    }
    if (
      forceAbortIfStale &&
      silenceTimeoutMs > 0 &&
      status === 'connected' &&
      Date.now() - lastChunkAt >= silenceTimeoutMs / 2
    ) {
      abortAttempt()
    }
  }

  const onVisibility = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      wakeNow(true)
    }
  }
  const onWakeEvent = (): void => wakeNow(true)
  const attachWake =
    options.enableLifecycleWake !== false &&
    typeof window !== 'undefined' &&
    typeof document !== 'undefined'
  if (attachWake) {
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', onWakeEvent)
    window.addEventListener('online', onWakeEvent)
  }

  report('connecting')

  const run = async (): Promise<void> => {
    while (!closed) {
      const attemptController = new AbortController()
      controller = attemptController
      let silenceTimer: ReturnType<typeof setTimeout> | null = null
      const clearSilence = (): void => {
        if (silenceTimer !== null) {
          clearTimeout(silenceTimer)
          silenceTimer = null
        }
      }
      // Reset on ANY raw chunk before SseParser drops `: keepalive` comment lines.
      const resetSilence = (): void => {
        lastChunkAt = Date.now()
        clearSilence()
        if (silenceTimeoutMs <= 0) return
        silenceTimer = setTimeout(() => {
          silenceTimer = null
          abortAttempt()
        }, silenceTimeoutMs)
      }
      try {
        const token = options.getToken()
        if (!token) {
          if (!closed) report('closed')
          return
        }
        const headers: Record<string, string> = { authorization: `Bearer ${token}` }
        const lastId = options.getLastEventId?.()
        if (lastId) headers['last-event-id'] = lastId
        const url = options.getUrl ? options.getUrl() : options.url
        const response = await fetchFn(url, {
          headers,
          signal: attemptController.signal,
          redirect: 'manual',
        })
        if (closed) {
          void response.body?.cancel().catch(() => undefined)
          return
        }
        if (await isCfAccessInvalidResponse(response)) {
          void response.body?.cancel().catch(() => undefined)
          report('closed')
          options.onCfAccessExpired?.()
          return
        }
        if (await isDeviceUnauthorizedResponse(response)) {
          void response.body?.cancel().catch(() => undefined)
          report('closed')
          options.onUnauthorized?.()
          return
        }
        if (response.status === 404) {
          void response.body?.cancel().catch(() => undefined)
          report('closed')
          options.onFrame({ event: 'not_found', data: {} })
          return
        }
        if (!response.ok || !response.body) {
          void response.body?.cancel().catch(() => undefined)
          throw new Error(`SSE HTTP ${response.status}`)
        }
        report('connected')
        backoffMs = initialBackoffMs
        resetSilence()
        const reader = response.body.getReader()
        activeReader = reader
        const decoder = new TextDecoder()
        const parser = new SseParser()
        for (;;) {
          const { done, value } = await reader.read()
          if (closed || done) break
          if (value && value.byteLength > 0) resetSilence()
          for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
            if (closed) return
            options.onFrame(frame)
          }
        }
        for (const frame of parser.push(decoder.decode())) {
          if (closed) return
          options.onFrame(frame)
        }
      } catch {
        // Network drop, silence timeout, or abort; reconnect below unless closed.
      } finally {
        activeReader = null
        clearSilence()
      }
      if (closed) return
      report('reconnecting')
      const waitMs = backoffMs
      backoffMs = Math.min(backoffMs * 2, maxBackoffMs)
      await sleep(waitMs)
    }
  }

  void run()

  return () => {
    if (closed) return
    closed = true
    if (attachWake) {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', onWakeEvent)
      window.removeEventListener('online', onWakeEvent)
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    wakeSleep = null
    abortAttempt()
    controller = null
    report('closed')
  }
}
