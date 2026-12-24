import type net from 'node:net'
import { z } from 'zod'
import { connectOrSpawnPtyHostSocket } from './ptyHostConnect'
import {
  ptyHostResponseSchema,
  ptyInfoSchema,
  PtyLimitError,
  type PtyAttachment,
  type PtyBroker,
  type PtyCreateOptions,
  type PtyHostRequest,
  type PtyInfo,
} from './ptyHostProtocol'
import { createLocalPtyBroker } from './ptyRegistry'
import { PtyRingBuffer } from './ptyRingBuffer'
import {
  buildPtyHostEnv,
  resolveDefaultPtyHostScript,
  resolvePtyHostSocketPath,
} from './ptySocketPath'

export { buildPtyHostEnv }

const attachReplySchema = z
  .object({
    ptyId: z.string().min(1),
    scrollback: z.string(),
    alive: z.boolean(),
    exitCode: z.number().int().nullable(),
  })
  .nullable()

interface LocalAttachmentState {
  alive: boolean
  exitCode: number | null
  exitedEarly: boolean
  detached: boolean
  readonly preSubBuffer: PtyRingBuffer
  readonly dataListeners: Set<(data: string) => void>
  readonly exitListeners: Set<(code: number) => void>
}

export interface DetachedPtyBrokerOptions {
  readonly dataDir: string
  readonly socketPath?: string
  readonly ptyHostScriptPath?: string
  readonly idleExitMs?: number
  readonly allowLocalFallback?: boolean
}

/** Detached Unix-socket client for `out/pty-host/index.js`; falls back locally on win32/unbuilt tests. */
export function createDetachedPtyBroker(options: DetachedPtyBrokerOptions): PtyBroker {
  const socketPath =
    options.socketPath ?? resolvePtyHostSocketPath(options.dataDir, { createDir: true })
  const scriptPath = options.ptyHostScriptPath ?? resolveDefaultPtyHostScript()
  if (!socketPath || (!scriptPath && options.allowLocalFallback !== false)) {
    return createLocalPtyBroker()
  }
  if (!scriptPath) throw new Error('pty-host bundle not found; run npm run build first')

  let socket: net.Socket | null = null
  let connectingPromise: Promise<net.Socket> | null = null
  let nextReqId = 1
  let nextAttachId = 1
  let disconnectGen = 0
  const pending = new Map<
    number,
    { resolve: (data: unknown) => void; reject: (err: Error) => void }
  >()
  const activeAttachments = new Map<number, LocalAttachmentState>()

  const resetSocket = (reason: Error): void => {
    const old = socket
    socket = null
    if (old && !old.destroyed) old.destroy()
    for (const entry of pending.values()) entry.reject(reason)
    pending.clear()
    const remaining = [...activeAttachments.values()]
    activeAttachments.clear()
    for (const st of remaining) {
      if (st.detached) continue
      st.alive = false
      st.exitCode = -1
      st.exitedEarly = true
      for (const cb of [...st.exitListeners]) cb(-1)
    }
  }

  const dispatchFrame = (rawText: string): void => {
    let raw: unknown
    try {
      raw = JSON.parse(rawText)
    } catch {
      resetSocket(new Error('Invalid PTY host JSON frame'))
      return
    }
    const parsed = ptyHostResponseSchema.safeParse(raw)
    if (!parsed.success) {
      resetSocket(new Error('Invalid PTY host frame schema'))
      return
    }
    const frame = parsed.data
    if (frame.type === 'res') {
      const waiter = pending.get(frame.id)
      if (!waiter) return
      pending.delete(frame.id)
      if (frame.ok) waiter.resolve(frame.data)
      else if (frame.code === 'pty_limit') waiter.reject(new PtyLimitError(frame.error))
      else waiter.reject(new Error(frame.error))
      return
    }
    const st = activeAttachments.get(frame.attachId)
    if (!st || st.detached) return
    if (frame.type === 'data') {
      if (st.dataListeners.size > 0) for (const cb of [...st.dataListeners]) cb(frame.data)
      else st.preSubBuffer.push(frame.data)
    } else {
      st.alive = false
      st.exitCode = frame.code
      st.exitedEarly = true
      for (const cb of [...st.exitListeners]) cb(frame.code)
    }
  }

  const ensureConnected = async (): Promise<net.Socket> => {
    if (socket && !socket.destroyed) return socket
    if (connectingPromise) return connectingPromise
    const gen = disconnectGen
    connectingPromise = connectOrSpawnPtyHostSocket({
      socketPath,
      scriptPath,
      idleExitMs: options.idleExitMs,
      onLine: dispatchFrame,
      onActiveClose: (conn, err) => {
        if (socket === conn) resetSocket(err)
      },
    })
      .then((conn) => {
        if (gen !== disconnectGen) {
          conn.destroy()
          throw new Error('PTY broker disconnected')
        }
        if (conn.destroyed) throw new Error('PTY host disconnected during connect')
        socket = conn
        return conn
      })
      .finally(() => {
        if (gen === disconnectGen) connectingPromise = null
      })
    return connectingPromise
  }

  type ReqBody = PtyHostRequest extends infer R
    ? R extends { id: number }
      ? Omit<R, 'id'>
      : never
    : never
  const writeOnSocket = (conn: net.Socket, body: ReqBody): Promise<unknown> => {
    const id = nextReqId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      conn.write(`${JSON.stringify({ ...body, id })}\n`, (err) => {
        if (err) {
          pending.delete(id)
          reject(err)
        }
      })
    })
  }
  const sendReq = (body: ReqBody): Promise<unknown> =>
    socket && !socket.destroyed
      ? writeOnSocket(socket, body)
      : ensureConnected().then((conn) => writeOnSocket(conn, body))

  const sendDetachBestEffort = (attachId: number): void => {
    if (socket && !socket.destroyed) void sendReq({ type: 'detach', attachId }).catch(() => {})
  }

  return {
    list: async (): Promise<PtyInfo[]> =>
      z.array(ptyInfoSchema).parse(await sendReq({ type: 'list' })),
    create: async (opts: PtyCreateOptions): Promise<PtyInfo> =>
      ptyInfoSchema.parse(await sendReq({ type: 'create', ...opts })),
    async attach(ptyId: string): Promise<PtyAttachment | null> {
      const gen = disconnectGen
      const attachId = nextAttachId++
      const st: LocalAttachmentState = {
        alive: true,
        exitCode: null,
        exitedEarly: false,
        detached: false,
        preSubBuffer: new PtyRingBuffer(),
        dataListeners: new Set(),
        exitListeners: new Set(),
      }
      activeAttachments.set(attachId, st)
      let raw: unknown
      try {
        raw = await sendReq({ type: 'attach', ptyId, attachId })
      } catch (err) {
        activeAttachments.delete(attachId)
        throw err
      }
      if (gen !== disconnectGen) {
        activeAttachments.delete(attachId)
        throw new Error('PTY broker disconnected')
      }
      let reply: z.infer<typeof attachReplySchema>
      try {
        reply = attachReplySchema.parse(raw)
      } catch (err) {
        activeAttachments.delete(attachId)
        sendDetachBestEffort(attachId)
        throw err
      }
      if (!reply) {
        activeAttachments.delete(attachId)
        return null
      }
      if (!st.exitedEarly) {
        st.alive = reply.alive
        st.exitCode = reply.exitCode
      }
      return {
        ptyId: reply.ptyId,
        scrollback: reply.scrollback,
        get alive(): boolean {
          return st.alive
        },
        get exitCode(): number | null {
          return st.exitCode
        },
        write: (d) => {
          if (st.detached || !st.alive || d.length === 0) return
          for (let i = 0; i < d.length;) {
            let end = Math.min(d.length, i + 65_536)
            if (
              end < d.length &&
              d.charCodeAt(end - 1) >= 0xd800 &&
              d.charCodeAt(end - 1) <= 0xdbff
            )
              end -= 1
            void sendReq({ type: 'write', attachId, data: d.slice(i, end) }).catch(() => {})
            i = end
          }
        },
        resize: (c, r) =>
          !st.detached &&
          st.alive &&
          void sendReq({ type: 'resize', attachId, cols: c, rows: r }).catch(() => {}),
        pause: () => {
          if (!st.detached && st.alive) void sendReq({ type: 'pause', attachId }).catch(() => {})
        },
        resume: () => {
          if (!st.detached && st.alive) void sendReq({ type: 'resume', attachId }).catch(() => {})
        },
        onData: (cb) => {
          if (st.detached) return () => undefined
          if (st.preSubBuffer.byteLength() > 0) {
            const buffered = st.preSubBuffer.snapshot()
            st.preSubBuffer.clear()
            cb(buffered)
          }
          if (!st.detached) st.dataListeners.add(cb)
          return () => st.dataListeners.delete(cb)
        },
        onExit: (cb) => {
          if (st.detached) return () => undefined
          st.exitListeners.add(cb)
          return () => st.exitListeners.delete(cb)
        },
        detach(): void {
          if (st.detached) return
          st.detached = true
          activeAttachments.delete(attachId)
          st.preSubBuffer.clear()
          st.dataListeners.clear()
          st.exitListeners.clear()
          sendDetachBestEffort(attachId)
        },
      }
    },
    kill: async (ptyId: string): Promise<boolean> =>
      z.object({ killed: z.boolean() }).parse(await sendReq({ type: 'kill', ptyId })).killed,
    async disconnect(): Promise<void> {
      disconnectGen += 1
      connectingPromise = null
      activeAttachments.clear()
      resetSocket(new Error('PTY broker disconnected'))
    },
  }
}
