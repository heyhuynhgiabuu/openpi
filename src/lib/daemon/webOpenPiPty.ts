import { z } from 'zod'
import type { PtyData, PtyExit } from '../ipc'
import type { DaemonClient } from './daemonClient'
import { runtimeCapabilities } from './runtimeCapabilities'

// Worst-case JSON-escaped control chars: 8_192 * 6 = 49_152 bytes (< 64 KiB WS maxPayload).
const MAX_CLIENT_DATA_CHUNK = 8_192

const ptyInfoSchema = z.object({
  id: z.string().min(1),
  cwd: z.string().min(1),
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(500),
  createdAt: z.number().int().nonnegative(),
  alive: z.boolean(),
  exitCode: z.number().int().nullable(),
})
export type WebPtyInfo = z.infer<typeof ptyInfoSchema>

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
  attach(ptyId: string): Promise<string>
  list(): Promise<WebPtyInfo[]>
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
 * Browser/Web adapter for `OpenPiAPI['pty']` backed by persistent `pty.*` RPCs and
 * `WS /api/v1/pty/:ptyId/attach?ticket=...`. `dispose()` detaches cleanly without killing
 * running shells; explicit `close(id)` kills the remote PTY.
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
  const teardownEntry = (id: string, entry: PtyClientEntry, killRemote: boolean): void => {
    if (entry.closed) return
    entry.closed = true
    if (entry.flushTimer !== null) {
      clearTimeout(entry.flushTimer)
      entry.flushTimer = null
    }
    if (entries.get(id) === entry) entries.delete(id)
    if (killRemote) {
      if (entry.ws.readyState === WsCtor.OPEN) {
        try {
          entry.ws.send(JSON.stringify({ type: 'close' }))
        } catch {}
      }
      void client.rpc('pty.kill', { ptyId: id }).catch(() => undefined)
    }
    try {
      entry.ws.close()
    } catch {}
  }

  const openAttached = async (ptyId: string): Promise<string> => {
    if (disposed) throw new Error('Terminal client has been disposed')
    if (!runtimeCapabilities().controlEnabled) {
      throw new Error('Interactive terminal requires control mode on the daemon host')
    }
    const ticketRes = await client.requestPtyAttachTicket(ptyId)
    if (disposed) throw new Error('Terminal client has been disposed')
    const ws = new WsCtor(client.buildPtyAttachWsUrl(ptyId, ticketRes.ticket))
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
      emitExit(ptyId, code)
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
      ws.addEventListener('open', () => {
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
        const prev = entries.get(ptyId)
        if (prev) teardownEntry(ptyId, prev, false)
        entries.set(ptyId, entry)
        entry.flushTimer = setTimeout(() => {
          entry.flushTimer = null
          if (entry.closed || (entries.has(ptyId) && entries.get(ptyId) !== entry)) return
          entry.ready = true
          for (const chunk of entry.pendingData) emitData(ptyId, chunk)
          entry.pendingData.length = 0
          if (entry.pendingExitCode !== null && !entry.exitEmitted) {
            entry.exitEmitted = true
            emitExit(ptyId, entry.pendingExitCode)
          }
          if (entry.remoteClosed) teardownEntry(ptyId, entry, false)
        }, 0)
        resolve()
      })
      ws.addEventListener('message', (event: MessageEvent) => {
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
          else emitData(ptyId, parsed.data.data)
        } else if (parsed.data.type === 'error') {
          const msg = `\r\n[${parsed.data.message}]\r\n`
          if (!entry.ready) entry.pendingData.push(msg)
          else emitData(ptyId, msg)
        } else {
          queueOrEmitExit(parsed.data.code)
        }
      })
      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true
          connecting.delete(abortConnecting)
          reject(new Error('Failed to connect terminal WebSocket'))
          return
        }
        if (!entry.closed && !entry.remoteClosed) {
          entry.remoteClosed = true
          if (entries.get(ptyId) === entry) entries.delete(ptyId)
          queueOrEmitExit(-1)
          if (entry.ready) teardownEntry(ptyId, entry, false)
        }
      })
      ws.addEventListener('close', () => {
        if (!settled) {
          settled = true
          connecting.delete(abortConnecting)
          reject(new Error('Terminal WebSocket closed before opening'))
          return
        }
        if (!entry.closed && !entry.remoteClosed) {
          entry.remoteClosed = true
          if (entries.get(ptyId) === entry) entries.delete(ptyId)
          queueOrEmitExit(0)
          if (entry.ready) teardownEntry(ptyId, entry, false)
        }
      })
    })
    return ptyId
  }

  return {
    async create(cwd: string, cols: number, rows: number): Promise<string> {
      if (disposed) throw new Error('Terminal client has been disposed')
      if (!runtimeCapabilities().controlEnabled) {
        throw new Error('Interactive terminal requires control mode on the daemon host')
      }
      const info = await client.rpc('pty.create', { cwd, cols, rows }, ptyInfoSchema)
      try {
        return await openAttached(info.id)
      } catch (err) {
        void client.rpc('pty.kill', { ptyId: info.id }).catch(() => undefined)
        throw err
      }
    },
    attach: openAttached,
    list: () => client.rpc('pty.list', {}, z.array(ptyInfoSchema)),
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
      if (entry) teardownEntry(id, entry, true)
      else void client.rpc('pty.kill', { ptyId: id }).catch(() => undefined)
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
      for (const [id, entry] of [...entries]) teardownEntry(id, entry, false)
      dataListeners.clear()
      exitListeners.clear()
    },
  }
}
