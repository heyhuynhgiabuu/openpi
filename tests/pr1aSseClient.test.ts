import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDaemonSseStream, SseParser, type SseFrame } from '../src/lib/daemon/sseStream'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function makeManualStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl
    },
  })
  const encoder = new TextEncoder()
  return {
    stream,
    push(text: string) {
      controller?.enqueue(encoder.encode(text))
    },
    close() {
      controller?.close()
    },
  }
}

describe('PR 1a SSE parser, raw-chunk silence watchdog, and wake recovery', () => {
  it('parses id: field alongside event: and data: while ignoring keepalive comments', () => {
    const parser = new SseParser()
    const frames = parser.push(
      ': keepalive\n\nid: 0123456789abcdef:42\nevent: permissions_changed\ndata: {"ok":true}\n\n'
    )
    expect(frames).toEqual([
      { id: '0123456789abcdef:42', event: 'permissions_changed', data: { ok: true } },
    ])
  })

  it('resets silence watchdog on raw : keepalive chunks and reconnects on true silence', async () => {
    vi.useFakeTimers()
    const encoder = new TextEncoder()
    let calls = 0
    const received: SseFrame[] = []
    const firstRef: { ctrl: ReadableStreamDefaultController<Uint8Array> | null } = { ctrl: null }
    let firstAborted = false

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const callIdx = calls
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          if (callIdx === 1) firstRef.ctrl = ctrl
          else {
            ctrl.enqueue(encoder.encode('id: aaaaaaaaaaaaaaaa:2\nevent: ping\ndata: {"n":2}\n\n'))
          }
        },
      })
      init?.signal?.addEventListener('abort', () => {
        if (callIdx === 1) firstAborted = true
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    })

    const stop = openDaemonSseStream({
      url: 'http://127.0.0.1:9999/api/v1/events',
      getToken: () => 'tok',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onFrame: (frame) => received.push(frame),
      silenceTimeoutMs: 1000,
      initialBackoffMs: 50,
      enableLifecycleWake: false,
    })

    try {
      await vi.advanceTimersByTimeAsync(10)
      expect(calls).toBe(1)

      // Raw keepalive comments at 600ms, 1200ms, 1800ms must keep the stream alive past 1000ms.
      for (let i = 0; i < 3; i += 1) {
        firstRef.ctrl?.enqueue(encoder.encode(': keepalive\n\n'))
        await vi.advanceTimersByTimeAsync(600)
        expect(firstAborted).toBe(false)
        expect(calls).toBe(1)
      }

      // True silence beyond 1000ms aborts and reconnects.
      await vi.advanceTimersByTimeAsync(1100)
      expect(firstAborted).toBe(true)
      expect(calls).toBeGreaterThanOrEqual(2)
      expect(received).toContainEqual({
        id: 'aaaaaaaaaaaaaaaa:2',
        event: 'ping',
        data: { n: 2 },
      })
    } finally {
      stop()
    }
  })

  it('wakes pending reconnect immediately on online event and sends Last-Event-ID', async () => {
    vi.useFakeTimers()
    const seenHeaders: Array<string | null> = []
    let calls = 0
    const s = makeManualStream()
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const h = new Headers(init?.headers)
      seenHeaders.push(h.get('last-event-id'))
      if (calls === 1) throw new Error('offline')
      return new Response(s.stream, { status: 200 })
    })

    const stop = openDaemonSseStream({
      url: 'http://127.0.0.1:9999/api/v1/events',
      getToken: () => 'tok',
      getLastEventId: () => '0123456789abcdef:9',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onFrame: () => undefined,
      initialBackoffMs: 10_000,
      maxBackoffMs: 15_000,
      silenceTimeoutMs: 30_000,
      enableLifecycleWake: true,
    })

    try {
      await vi.advanceTimersByTimeAsync(10)
      expect(calls).toBe(1)
      // Trigger `online` well before the 10s backoff expires.
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(20)
      expect(calls).toBe(2)
      expect(seenHeaders[1]).toBe('0123456789abcdef:9')
      s.close()
    } finally {
      stop()
    }
  })
})
