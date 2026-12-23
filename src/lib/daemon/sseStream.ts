import { isCfAccessInvalidResponse, isDeviceUnauthorizedResponse } from './cfAccessResponse'

export interface SseFrame {
  event: string
  data: unknown
}

export type SseStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed'

export interface DaemonSseStreamOptions {
  readonly url: string
  readonly getToken: () => string | null
  readonly onFrame: (frame: SseFrame) => void
  readonly onStatus?: (status: SseStatus) => void
  readonly onUnauthorized?: () => void
  readonly onCfAccessExpired?: () => void
  readonly fetchImpl?: typeof fetch
  readonly initialBackoffMs?: number
  readonly maxBackoffMs?: number
}

/** Incremental SSE frame parser tolerant of split chunks, CRLF/LF, and keepalive comments. */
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
  let event = 'message'
  const dataLines: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) continue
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
    return { event, data: JSON.parse(dataLines.join('\n')) }
  } catch {
    return null
  }
}

/**
 * Pure zero-DOM fetch-streaming SSE client (safe in both browsers and Node/Electron main).
 * Stops retrying on `401` (calling `onUnauthorized`) and `404` (emitting `not_found`).
 */
export function openDaemonSseStream(options: DaemonSseStreamOptions): () => void {
  const fetchFn: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const initialBackoffMs = options.initialBackoffMs ?? 1000
  const maxBackoffMs = options.maxBackoffMs ?? 15_000
  let closed = false
  let controller: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let status: SseStatus | null = null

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
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        resolve()
      }, ms)
    })

  report('connecting')

  const run = async (): Promise<void> => {
    let backoffMs = initialBackoffMs
    while (!closed) {
      controller = new AbortController()
      try {
        const token = options.getToken()
        if (!token) {
          if (!closed) report('closed')
          return
        }
        const response = await fetchFn(options.url, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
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
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        const parser = new SseParser()
        for (;;) {
          const { done, value } = await reader.read()
          if (closed || done) break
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
        // Network drop or abort; reconnect below unless closed.
      }
      if (closed) return
      report('reconnecting')
      await sleep(backoffMs)
      backoffMs = Math.min(backoffMs * 2, maxBackoffMs)
    }
  }

  void run()

  return () => {
    if (closed) return
    closed = true
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    controller?.abort()
    controller = null
    report('closed')
  }
}
