/**
 * pwa/sse — fetch-streaming SSE consumer.
 *
 * Native EventSource cannot set the Authorization header, so the stream is
 * read with fetch + a hand-parsed frame splitter. Frames are `event: <name>`
 * + `data: <json>` pairs separated by a blank line (the server's format).
 * A 401 clears the stored token and emits one `unauthorized` frame instead of
 * retrying forever with a dead credential.
 */
import { clearToken, storedToken } from './api'

export interface SseFrame {
  event: string
  data: unknown
}

export type SseStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed'

type SseStatusListener = (status: SseStatus) => void

/** Incremental SSE parser over text chunks; tolerant of split frames. */
export class SseParser {
  private buffer = ''

  push(chunk: string): SseFrame[] {
    this.buffer += chunk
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
  let data = ''
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) continue // comment/keepalive
    if (line.startsWith('event: ')) event = line.slice('event: '.length)
    if (line.startsWith('data: ')) data += line.slice('data: '.length)
  }
  if (!data) return null
  try {
    return { event, data: JSON.parse(data) }
  } catch {
    return null
  }
}

/**
 * Opens the event stream and calls `onFrame` for every parsed frame.
 * Returns a closer. Reconnects with capped backoff while the caller keeps it
 * open; the `closed` flag stops the loop after an explicit close.
 */
export function openEventStream(
  onFrame: (frame: SseFrame) => void,
  onStatus: SseStatusListener = () => {},
  url = '/api/events'
): () => void {
  let closed = false
  let controller: AbortController | null = null
  let status: SseStatus | null = null

  const report = (next: SseStatus): void => {
    if (status === next) return
    status = next
    onStatus(next)
  }
  report('connecting')

  const run = async (): Promise<void> => {
    let backoffMs = 1000
    while (!closed) {
      controller = new AbortController()
      try {
        const token = storedToken()
        if (!token) {
          if (!closed) report('closed')
          return
        }
        const response = await fetch(url, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
        if (closed) return
        if (response.status === 401) {
          // Revoked or stale pairing: stop retrying and reset to pairing.
          clearToken()
          report('closed')
          onFrame({ event: 'unauthorized', data: {} })
          return
        }
        if (response.status === 404) {
          void response.body?.cancel().catch(() => undefined)
          report('closed')
          onFrame({ event: 'not_found', data: {} })
          return
        }
        if (!response.ok || !response.body) throw new Error(`stream ${response.status}`)
        report('connected')
        backoffMs = 1000
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        const parser = new SseParser()
        for (;;) {
          const { done, value } = await reader.read()
          if (closed || done) break
          // `stream: true` holds back a multi-byte character split across chunks.
          for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
            if (closed) return
            onFrame(frame)
          }
        }
      } catch {
        // Aborted or dropped; fall through to the backoff.
      }
      if (closed) return
      report('reconnecting')
      await new Promise((resolve) => setTimeout(resolve, backoffMs))
      backoffMs = Math.min(backoffMs * 2, 15_000)
    }
  }

  void run()
  return () => {
    if (closed) return
    closed = true
    controller?.abort()
    report('closed')
  }
}
