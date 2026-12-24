import { z } from 'zod'
import type { PtyData, PtyExit } from '../ipc'
import type { DaemonClient } from './daemonClient'
import { runtimeCapabilities } from './runtimeCapabilities'
import {
  isPtyNotFoundError,
  MAX_RECONNECT_ATTEMPTS,
  ptyInfoSchema,
  reconnectDelayMs,
  serverMessageSchema,
  splitSurrogateSafeChunks,
  type WebPtyClient,
  type WebPtyClientOptions,
  type WebPtyInfo,
} from './webOpenPiPtyHelpers'

export type { WebPtyClient, WebPtyClientOptions, WebPtyInfo }

interface PtyClientEntry {
  ws: WebSocket
  ready: boolean
  closed: boolean
  remoteClosed: boolean
  exitedRemotely: boolean
  exitEmitted: boolean
  needsClear: boolean
  pendingData: string[]
  pendingExitCode: number | null
  flushTimer: ReturnType<typeof setTimeout> | null
}

/** Browser adapter for `OpenPiAPI['pty']`; `dispose()` detaches, dropped WS reconnects, `close()` kills. */
export function createWebPtyClient(
  client: DaemonClient,
  options: WebPtyClientOptions = {}
): WebPtyClient {
  const WsCtor = options.webSocketCtor ?? globalThis.WebSocket
  const entries = new Map<string, PtyClientEntry>()
  const reconnecting = new Map<string, ReturnType<typeof setTimeout>>()
  const closeGens = new Map<string, number>()
  const lastDims = new Map<string, { cols: number; rows: number }>()
  const genOf = (id: string): number => closeGens.get(id) ?? 0
  const connecting = new Map<string, Set<() => void>>()
  const dataListeners = new Set<(payload: PtyData) => void>()
  const exitListeners = new Set<(payload: PtyExit) => void>()
  let disposed = false

  const emitData = (id: string, data: string): void => {
    for (const listener of [...dataListeners]) listener({ id, data })
  }
  const emitExit = (id: string, code: number): void => {
    for (const listener of [...exitListeners]) listener({ id, code })
  }
  const clearReconnect = (id: string): void => {
    const timer = reconnecting.get(id)
    if (timer !== undefined) clearTimeout(timer)
    reconnecting.delete(id)
  }
  const sendJson = (entry: PtyClientEntry, payload: Record<string, unknown>): void => {
    if (entry.closed || entry.ws.readyState !== WsCtor.OPEN) return
    try {
      entry.ws.send(JSON.stringify(payload))
    } catch {}
  }
  const closeWs = (ws: WebSocket): void => {
    try {
      ws.close()
    } catch {}
  }
  const teardownEntry = (id: string, entry: PtyClientEntry, killRemote: boolean): void => {
    if (entry.closed) return
    if (killRemote) sendJson(entry, { type: 'close' })
    entry.closed = true
    if (entry.flushTimer !== null) clearTimeout(entry.flushTimer)
    entry.flushTimer = null
    if (entries.get(id) === entry) entries.delete(id)
    if (killRemote) void client.rpc('pty.kill', { ptyId: id }).catch(() => undefined)
    closeWs(entry.ws)
  }

  const scheduleReconnect = (ptyId: string, attempt = 0, gen = genOf(ptyId)): void => {
    if (disposed || reconnecting.has(ptyId) || gen !== genOf(ptyId)) return
    if (attempt >= MAX_RECONNECT_ATTEMPTS) {
      lastDims.delete(ptyId)
      emitExit(ptyId, -1)
      return
    }
    const timer = setTimeout(() => {
      reconnecting.delete(ptyId)
      if (disposed || entries.has(ptyId) || gen !== genOf(ptyId)) return
      void openAttached(ptyId, true, gen).catch((err: unknown) => {
        if (disposed || gen !== genOf(ptyId)) return
        if (!isPtyNotFoundError(err)) return scheduleReconnect(ptyId, attempt + 1, gen)
        lastDims.delete(ptyId)
        emitExit(ptyId, -1)
      })
    }, reconnectDelayMs(attempt))
    reconnecting.set(ptyId, timer)
  }

  const openAttached = async (
    ptyId: string,
    isReconnect = false,
    gen = genOf(ptyId)
  ): Promise<string> => {
    if (disposed) throw new Error('Terminal client has been disposed')
    if (!runtimeCapabilities().controlEnabled) {
      throw new Error('Interactive terminal requires control mode on the daemon host')
    }
    const ticketRes = await client.requestPtyAttachTicket(ptyId)
    const isDisposedOrStale = () => disposed || gen !== genOf(ptyId)
    if (isDisposedOrStale()) throw new Error('Terminal client has been disposed')
    const ws = new WsCtor(client.buildPtyAttachWsUrl(ptyId, ticketRes.ticket))
    const entry: PtyClientEntry = {
      ws,
      ready: false,
      closed: false,
      remoteClosed: false,
      exitedRemotely: false,
      exitEmitted: false,
      needsClear: isReconnect,
      pendingData: [],
      pendingExitCode: null,
      flushTimer: null,
    }
    const pushData = (raw: string): void => {
      const chunk = entry.needsClear ? `\x1b[2J\x1b[H${raw}` : raw
      entry.needsClear = false
      if (!entry.ready) entry.pendingData.push(chunk)
      else emitData(ptyId, chunk)
    }
    const queueOrEmitExit = (code: number): void => {
      if (entry.exitEmitted) return
      if (!entry.ready) {
        if (entry.pendingExitCode === null) entry.pendingExitCode = code
        return
      }
      entry.exitEmitted = true
      lastDims.delete(ptyId)
      clearReconnect(ptyId)
      emitExit(ptyId, code)
    }
    const handleDrop = (): void => {
      if (entry.closed || entry.remoteClosed) return
      entry.remoteClosed = true
      if (entries.get(ptyId) === entry) entries.delete(ptyId)
      if (!entry.exitedRemotely && !disposed) {
        if (entry.ready) teardownEntry(ptyId, entry, false)
        scheduleReconnect(ptyId, 0, gen)
        return
      }
      if (entry.ready) teardownEntry(ptyId, entry, false)
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const abortConnecting = (): void => {
        if (settled) return
        settled = true
        entry.closed = true
        connecting.get(ptyId)?.delete(abortConnecting)
        closeWs(ws)
        reject(new Error('Terminal client has been disposed'))
      }
      const connSet = connecting.get(ptyId) ?? new Set<() => void>()
      connSet.add(abortConnecting)
      connecting.set(ptyId, connSet)
      ws.addEventListener('open', () => {
        if (settled) return
        settled = true
        connecting.get(ptyId)?.delete(abortConnecting)
        if (disposed || gen !== genOf(ptyId)) {
          entry.closed = true
          closeWs(ws)
          reject(new Error('Terminal client has been disposed'))
          return
        }
        clearReconnect(ptyId)
        const prev = entries.get(ptyId)
        if (prev) teardownEntry(ptyId, prev, false)
        entries.set(ptyId, entry)
        const dims = lastDims.get(ptyId)
        if (isReconnect && dims) sendJson(entry, { type: 'resize', ...dims })
        entry.flushTimer = setTimeout(() => {
          entry.flushTimer = null
          if (entry.closed || (entries.has(ptyId) && entries.get(ptyId) !== entry)) return
          entry.ready = true
          for (const chunk of entry.pendingData) emitData(ptyId, chunk)
          entry.pendingData.length = 0
          if (entry.pendingExitCode !== null && !entry.exitEmitted) {
            entry.exitEmitted = true
            lastDims.delete(ptyId)
            clearReconnect(ptyId)
            emitExit(ptyId, entry.pendingExitCode)
          }
          if (entry.remoteClosed) teardownEntry(ptyId, entry, false)
        }, 0)
        resolve()
      })
      ws.addEventListener('message', (event: MessageEvent) => {
        if (entry.closed || typeof event.data !== 'string') return
        let decoded: unknown
        try {
          decoded = JSON.parse(event.data)
        } catch {
          return
        }
        const parsed = serverMessageSchema.safeParse(decoded)
        if (!parsed.success) return
        if (parsed.data.type === 'data') pushData(parsed.data.data)
        else if (parsed.data.type === 'error') pushData(`\r\n[${parsed.data.message}]\r\n`)
        else {
          entry.exitedRemotely = true
          queueOrEmitExit(parsed.data.code)
        }
      })
      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true
          entry.closed = true
          connecting.get(ptyId)?.delete(abortConnecting)
          reject(new Error('Failed to connect terminal WebSocket'))
          return
        }
        handleDrop()
      })
      ws.addEventListener('close', () => {
        if (!settled) {
          settled = true
          entry.closed = true
          connecting.get(ptyId)?.delete(abortConnecting)
          reject(new Error('Terminal WebSocket closed before opening'))
          return
        }
        handleDrop()
      })
    })
    return ptyId
  }

  const cancelAndTeardown = (id: string, killRemote: boolean): void => {
    closeGens.set(id, genOf(id) + 1)
    clearReconnect(id)
    lastDims.delete(id)
    for (const abort of [...(connecting.get(id) ?? [])]) abort()
    connecting.delete(id)
    const entry = entries.get(id)
    if (entry) teardownEntry(id, entry, killRemote)
    else if (killRemote) void client.rpc('pty.kill', { ptyId: id }).catch(() => undefined)
  }

  return {
    async create(cwd: string, cols: number, rows: number): Promise<string> {
      if (disposed) throw new Error('Terminal client has been disposed')
      if (!runtimeCapabilities().controlEnabled) {
        throw new Error('Interactive terminal requires control mode on the daemon host')
      }
      const info = await client.rpc('pty.create', { cwd, cols, rows }, ptyInfoSchema)
      lastDims.set(info.id, { cols, rows })
      try {
        return await openAttached(info.id, false)
      } catch (err) {
        lastDims.delete(info.id)
        void client.rpc('pty.kill', { ptyId: info.id }).catch(() => undefined)
        throw err
      }
    },
    attach: (ptyId) => openAttached(ptyId, false),
    list: () => client.rpc('pty.list', {}, z.array(ptyInfoSchema)),
    write(id: string, data: string): void {
      const entry = entries.get(id)
      if (!entry || data.length === 0) return
      for (const chunk of splitSurrogateSafeChunks(data))
        sendJson(entry, { type: 'data', data: chunk })
    },
    resize(id: string, cols: number, rows: number): void {
      const safeCols = Math.max(1, Math.min(500, Math.floor(cols)))
      const safeRows = Math.max(1, Math.min(500, Math.floor(rows)))
      lastDims.set(id, { cols: safeCols, rows: safeRows })
      const entry = entries.get(id)
      if (entry) sendJson(entry, { type: 'resize', cols: safeCols, rows: safeRows })
    },
    detach: (id) => cancelAndTeardown(id, false),
    close: (id) => cancelAndTeardown(id, true),
    onData: (cb) => (dataListeners.add(cb), () => void dataListeners.delete(cb)),
    onExit: (cb) => (exitListeners.add(cb), () => void exitListeners.delete(cb)),
    dispose(): void {
      disposed = true
      for (const timer of reconnecting.values()) clearTimeout(timer)
      reconnecting.clear()
      for (const set of connecting.values()) for (const abort of [...set]) abort()
      connecting.clear()
      for (const [id, entry] of [...entries]) teardownEntry(id, entry, false)
      dataListeners.clear()
      exitListeners.clear()
    },
  }
}
