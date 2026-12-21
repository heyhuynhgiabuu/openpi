import { z } from 'zod'
import type { PtyData, PtyExit } from '../ipc'
import type { DaemonClient } from './daemonClient'
import { runtimeCapabilities } from './runtimeCapabilities'

// Worst-case JSON-escaped control chars: 8_192 * 6 = 49_152 bytes (< 64 KiB WS maxPayload).
const MAX_CLIENT_DATA_CHUNK = 8_192

const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('data'), data: z.string() }),
  z.object({ type: z.literal('exit'), code: z.number() }),
  z.object({ type: z.literal('error'), message: z.string() }),
])

interface PtyClientEntry {
  ws: WebSocket
  ready: boolean
  closed: boolean
  remoteClosed: boolean
  exitEmitted: boolean
  pendingData: string[]
  pendingExitCode: number | null
  flushTimer: ReturnType<typeof setTimeout> | null
}

export interface WebPtyClient {
  create(cwd: string, cols: number, rows: number): Promise<string>
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  close(id: string): void
  onData(cb: (payload: PtyData) => void): () => void
  onExit(cb: (payload: PtyExit) => void): () => void
  dispose(): void
}

export interface WebPtyClientOptions {
  readonly webSocketCtor?: typeof WebSocket
}

/**
 * Browser/Web adapter for `OpenPiAPI['pty']` backed by `POST /api/pty/ticket` and
 * `WS /api/pty/ws?ticket=...`. Buffers early `data`/`exit` frames on `setTimeout(..., 0)`
 * so `TerminalPane.tsx` never misses the initial prompt when subscribing inside `.then()`.
 */
export function createWebPtyClient(
  client: DaemonClient,
  options: WebPtyClientOptions = {}
): WebPtyClient {
  const WsCtor = options.webSocketCtor ?? globalThis.WebSocket
  const entries = new Map<string, PtyClientEntry>()
  const connecting = new Set<() => void>()
  const dataListeners = new Set<(payload: PtyData) => void>()
  const exitListeners = new Set<(payload: PtyExit) => void>()
  let nextId = 1
  let disposed = false

  const emitData = (id: string, data: string): void => {
    for (const listener of [...dataListeners]) listener({ id, data })
  }

  const emitExit = (id: string, code: number): void => {
    for (const listener of [...exitListeners]) listener({ id, code })
  }

  const sendJson = (entry: PtyClientEntry, payload: Record<string, unknown>): void => {
    if (entry.closed || entry.ws.readyState !== WsCtor.OPEN) return
    try {
      entry.ws.send(JSON.stringify(payload))
    } catch {
      // Socket closed concurrently.
    }
  }

  const teardownEntry = (id: string, entry: PtyClientEntry, sendCloseFrame: boolean): void => {
    if (entry.closed) return
    entry.closed = true
    if (entry.flushTimer !== null) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = null
    }
    entries.delete(id)
    if (sendCloseFrame && entry.ws.readyState === WsCtor.OPEN) {
      try {
        entry.ws.send(JSON.stringify({ type: 'close' }))
      } catch {
        // Ignore send failure during close.
      }
    }
    try {
      entry.ws.close()
    } catch {
      // Ignore already-closed socket.
    }
  }

  return {
    async create(cwd: string, cols: number, rows: number): Promise<string> {
      if (disposed) throw new Error('Terminal client has been disposed')
      if (!runtimeCapabilities().controlEnabled) {
        throw new Error('Interactive terminal requires control mode on the daemon host')
      }
      const ticketRes = await client.requestPtyTicket(cwd, cols, rows)
      if (disposed) throw new Error('Terminal client has been disposed')
      const ws = new WsCtor(client.buildPtyWsUrl(ticketRes.ticket))
      const id = `web-pty-${nextId++}`
      const entry: PtyClientEntry = {
        ws,
        ready: false,
        closed: false,
        remoteClosed: false,
        exitEmitted: false,
        pendingData: [],
        pendingExitCode: null,
        flushTimer: null,
      }

      const queueOrEmitExit = (code: number): void => {
        if (entry.exitEmitted) return
        if (!entry.ready) {
          if (entry.pendingExitCode === null) entry.pendingExitCode = code
          return
        }
        entry.exitEmitted = true
        emitExit(id, code)
      }

      await new Promise<void>((resolve, reject) => {
        let settled = false
        const abortConnecting = (): void => {
          if (settled) return
          settled = true
          entry.closed = true
          connecting.delete(abortConnecting)
          try {
            ws.close()
          } catch {
            // Ignore.
          }
          reject(new Error('Terminal client has been disposed'))
        }
        connecting.add(abortConnecting)
        const onOpen = (): void => {
          if (settled) return
          settled = true
          connecting.delete(abortConnecting)
          if (disposed) {
            try {
              ws.close()
            } catch {
              // Ignore.
            }
            reject(new Error('Terminal client has been disposed'))
            return
          }
          entries.set(id, entry)
          // Flush buffered early chunks on a macrotask so TerminalPane attaches inside `.then()`.
          entry.flushTimer = setTimeout(() => {
            entry.flushTimer = null
            if (entry.closed) return
            entry.ready = true
            for (const chunk of entry.pendingData) emitData(id, chunk)
            entry.pendingData.length = 0
            if (entry.pendingExitCode !== null && !entry.exitEmitted) {
              entry.exitEmitted = true
              emitExit(id, entry.pendingExitCode)
            }
            if (entry.remoteClosed) teardownEntry(id, entry, false)
          }, 0)
          resolve()
        }
        const onMessage = (event: MessageEvent): void => {
          if (typeof event.data !== 'string') return
          let decoded: unknown
          try {
            decoded = JSON.parse(event.data)
          } catch {
            return
          }
          const parsed = serverMessageSchema.safeParse(decoded)
          if (!parsed.success) return
          if (parsed.data.type === 'data') {
            if (!entry.ready) entry.pendingData.push(parsed.data.data)
            else emitData(id, parsed.data.data)
          } else if (parsed.data.type === 'error') {
            const msg = `\r\n[${parsed.data.message}]\r\n`
            if (!entry.ready) entry.pendingData.push(msg)
            else emitData(id, msg)
          } else {
            queueOrEmitExit(parsed.data.code)
          }
        }
        const onError = (): void => {
          if (!settled) {
            settled = true
            connecting.delete(abortConnecting)
            reject(new Error('Failed to connect terminal WebSocket'))
            return
          }
          if (!entry.closed && !entry.remoteClosed) {
            entry.remoteClosed = true
            entries.delete(id)
            queueOrEmitExit(-1)
            if (entry.ready) teardownEntry(id, entry, false)
          }
        }
        const onClose = (): void => {
          if (!settled) {
            settled = true
            connecting.delete(abortConnecting)
            reject(new Error('Terminal WebSocket closed before opening'))
            return
          }
          if (!entry.closed && !entry.remoteClosed) {
            entry.remoteClosed = true
            entries.delete(id)
            queueOrEmitExit(0)
            if (entry.ready) teardownEntry(id, entry, false)
          }
        }
        ws.addEventListener('open', onOpen)
        ws.addEventListener('message', onMessage)
        ws.addEventListener('error', onError)
        ws.addEventListener('close', onClose)
      })

      return id
    },

    write(id: string, data: string): void {
      const entry = entries.get(id)
      if (!entry || data.length === 0) return
      for (let i = 0; i < data.length;) {
        let end = Math.min(data.length, i + MAX_CLIENT_DATA_CHUNK)
        if (end < data.length) {
          const code = data.charCodeAt(end - 1)
          if (code >= 0xd800 && code <= 0xdbff) end -= 1
        }
        sendJson(entry, { type: 'data', data: data.slice(i, end) })
        i = end
      }
    },

    resize(id: string, cols: number, rows: number): void {
      const entry = entries.get(id)
      if (!entry) return
      sendJson(entry, {
        type: 'resize',
        cols: Math.max(1, Math.min(500, Math.floor(cols))),
        rows: Math.max(1, Math.min(500, Math.floor(rows))),
      })
    },

    close(id: string): void {
      const entry = entries.get(id)
      if (!entry) return
      teardownEntry(id, entry, true)
    },

    onData(cb: (payload: PtyData) => void): () => void {
      dataListeners.add(cb)
      return () => {
        dataListeners.delete(cb)
      }
    },

    onExit(cb: (payload: PtyExit) => void): () => void {
      exitListeners.add(cb)
      return () => {
        exitListeners.delete(cb)
      }
    },

    dispose(): void {
      disposed = true
      for (const abort of [...connecting]) abort()
      connecting.clear()
      for (const [id, entry] of [...entries]) teardownEntry(id, entry, true)
      dataListeners.clear()
      exitListeners.clear()
    },
  }
}
