import { spawn } from 'node:child_process'
import net from 'node:net'
import { z } from 'zod'
import { withFileMutex } from './lockGuard'
import {
  MAX_IPC_LINE_BYTES,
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
import {
  assertOwnedSocketFile,
  buildPtyHostEnv,
  resolveDefaultPtyHostScript,
  resolvePtyHostSocketPath,
} from './ptySocketPath'

export { buildPtyHostEnv }

const CONNECT_TIMEOUT_MS = 5_000
const CONNECT_POLL_MS = 50

const attachReplySchema = z
  .object({
    ptyId: z.string().min(1),
    scrollback: z.string(),
    alive: z.boolean(),
    exitCode: z.number().int().nullable(),
  })
  .nullable()

export interface DetachedPtyBrokerOptions {
  readonly dataDir: string
  readonly socketPath?: string
  readonly ptyHostScriptPath?: string
  readonly idleExitMs?: number
  readonly allowLocalFallback?: boolean
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Detached Unix-socket client for `out/pty-host/index.js`; falls back locally on win32/unbuilt tests. */
export function createDetachedPtyBroker(options: DetachedPtyBrokerOptions): PtyBroker {
  const socketPath =
    options.socketPath ?? resolvePtyHostSocketPath(options.dataDir, { createDir: true })
  const scriptPath = options.ptyHostScriptPath ?? resolveDefaultPtyHostScript()
  if (!socketPath || (!scriptPath && options.allowLocalFallback !== false)) {
    return createLocalPtyBroker()
  }
  if (!scriptPath) {
    throw new Error('pty-host bundle not found; run npm run build first')
  }

  let socket: net.Socket | null = null
  let connectingPromise: Promise<net.Socket> | null = null
  let nextReqId = 1
  const pending = new Map<
    number,
    { resolve: (data: unknown) => void; reject: (err: Error) => void }
  >()
  const dataSubs = new Map<string, Set<(data: string) => void>>()
  const exitSubs = new Map<string, Set<(code: number) => void>>()
  const attachRefCounts = new Map<string, number>()

  const resetSocket = (reason: Error): void => {
    const old = socket
    socket = null
    if (old && !old.destroyed) old.destroy()
    for (const entry of pending.values()) entry.reject(reason)
    pending.clear()
    attachRefCounts.clear()
    const remainingExits = [...exitSubs.values()]
    dataSubs.clear()
    exitSubs.clear()
    for (const listeners of remainingExits) for (const cb of [...listeners]) cb(-1)
  }

  const openSocket = (): Promise<net.Socket> =>
    new Promise((resolve, reject) => {
      try {
        assertOwnedSocketFile(socketPath)
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
        return
      }
      const conn = net.createConnection(socketPath)
      let settled = false
      let buffered = ''
      conn.once('connect', () => {
        settled = true
        resolve(conn)
      })
      conn.on('data', (chunk: Buffer) => {
        buffered += chunk.toString('utf8')
        if (Buffer.byteLength(buffered, 'utf8') > MAX_IPC_LINE_BYTES) {
          resetSocket(new Error('PTY host frame exceeded size limit'))
          return
        }
        for (;;) {
          const nl = buffered.indexOf('\n')
          if (nl === -1) break
          const line = buffered.slice(0, nl).trim()
          buffered = buffered.slice(nl + 1)
          if (!line) continue
          let raw: unknown
          try {
            raw = JSON.parse(line)
          } catch {
            continue
          }
          const parsed = ptyHostResponseSchema.safeParse(raw)
          if (!parsed.success) continue
          const frame = parsed.data
          if (frame.type === 'res') {
            const waiter = pending.get(frame.id)
            if (!waiter) continue
            pending.delete(frame.id)
            if (frame.ok) waiter.resolve(frame.data)
            else if (frame.code === 'pty_limit') waiter.reject(new PtyLimitError(frame.error))
            else waiter.reject(new Error(frame.error))
          } else if (frame.type === 'data') {
            for (const cb of [...(dataSubs.get(frame.ptyId) ?? [])]) cb(frame.data)
          } else {
            for (const cb of [...(exitSubs.get(frame.ptyId) ?? [])]) cb(frame.code)
          }
        }
      })
      conn.once('error', (err) => {
        if (!settled) {
          settled = true
          reject(err)
        } else {
          resetSocket(err)
        }
      })
      conn.once('close', () => {
        if (socket === conn) resetSocket(new Error('PTY host disconnected'))
      })
    })

  const isMissingSocket = (err: unknown): boolean => {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
    return code === 'ENOENT' || code === 'ECONNREFUSED'
  }

  const ensureConnected = async (): Promise<net.Socket> => {
    if (socket && !socket.destroyed) return socket
    if (connectingPromise) return connectingPromise
    connectingPromise = (async () => {
      try {
        try {
          return (socket = await openSocket())
        } catch (err) {
          if (!isMissingSocket(err)) throw err
        }
        await withFileMutex(`${socketPath}.spawn.lock`, async () => {
          try {
            socket = await openSocket()
            return
          } catch (err) {
            if (!isMissingSocket(err)) throw err
          }
          const child = spawn(process.execPath, [scriptPath], {
            detached: true,
            stdio: 'ignore',
            env: buildPtyHostEnv(socketPath, process.env, options.idleExitMs),
          })
          child.unref()
          const deadline = Date.now() + CONNECT_TIMEOUT_MS
          while (Date.now() < deadline) {
            await delay(CONNECT_POLL_MS)
            try {
              const conn = await openSocket()
              socket = conn
              return
            } catch {
              // Wait for pty-host socket listener.
            }
          }
          throw new Error('Timed out waiting for detached pty-host to start')
        })
        if (!socket) throw new Error('Failed to connect to detached pty-host')
        return socket
      } finally {
        connectingPromise = null
      }
    })()
    return connectingPromise
  }

  const sendReq = async (
    body: PtyHostRequest extends infer R
      ? R extends { id: number }
        ? Omit<R, 'id'>
        : never
      : never
  ): Promise<unknown> => {
    const conn = await ensureConnected()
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

  const removeSubs = (
    ptyId: string,
    ownData: Set<(d: string) => void>,
    ownExit: Set<(c: number) => void>
  ) => {
    const dSet = dataSubs.get(ptyId)
    if (dSet) {
      for (const cb of ownData) dSet.delete(cb)
      if (dSet.size === 0) dataSubs.delete(ptyId)
    }
    const eSet = exitSubs.get(ptyId)
    if (eSet) {
      for (const cb of ownExit) eSet.delete(cb)
      if (eSet.size === 0) exitSubs.delete(ptyId)
    }
    ownData.clear()
    ownExit.clear()
  }

  return {
    async list(): Promise<PtyInfo[]> {
      return z.array(ptyInfoSchema).parse(await sendReq({ op: 'list' }))
    },
    async create(createOpts: PtyCreateOptions): Promise<PtyInfo> {
      return ptyInfoSchema.parse(await sendReq({ op: 'create', ...createOpts }))
    },
    async attach(ptyId: string): Promise<PtyAttachment | null> {
      const reply = attachReplySchema.parse(await sendReq({ op: 'attach', ptyId }))
      if (!reply) return null
      attachRefCounts.set(ptyId, (attachRefCounts.get(ptyId) ?? 0) + 1)
      const ownData = new Set<(data: string) => void>()
      const ownExit = new Set<(code: number) => void>()
      let detached = false
      const sub = <T>(map: Map<string, Set<T>>, own: Set<T>, listener: T): (() => void) => {
        if (detached) return () => undefined
        own.add(listener)
        const set = map.get(ptyId) ?? new Set<T>()
        set.add(listener)
        map.set(ptyId, set)
        return () => {
          own.delete(listener)
          map.get(ptyId)?.delete(listener)
        }
      }
      return {
        ptyId: reply.ptyId,
        scrollback: reply.scrollback,
        alive: reply.alive,
        exitCode: reply.exitCode,
        write: (d) => !detached && void sendReq({ op: 'write', ptyId, data: d }).catch(() => {}),
        resize: (c, r) =>
          !detached && void sendReq({ op: 'resize', ptyId, cols: c, rows: r }).catch(() => {}),
        pause: () => undefined,
        resume: () => undefined,
        onData: (listener) => sub(dataSubs, ownData, listener),
        onExit: (listener) => sub(exitSubs, ownExit, listener),
        detach(): void {
          if (detached) return
          detached = true
          removeSubs(ptyId, ownData, ownExit)
          const next = (attachRefCounts.get(ptyId) ?? 1) - 1
          if (next > 0) {
            attachRefCounts.set(ptyId, next)
            return
          }
          attachRefCounts.delete(ptyId)
          if (socket && !socket.destroyed) void sendReq({ op: 'detach', ptyId }).catch(() => {})
        },
      }
    },
    async kill(ptyId: string): Promise<boolean> {
      const res = z.object({ killed: z.boolean() }).parse(await sendReq({ op: 'kill', ptyId }))
      return res.killed
    },
    async disconnect(): Promise<void> {
      dataSubs.clear()
      exitSubs.clear()
      resetSocket(new Error('PTY broker disconnected'))
    },
  }
}
