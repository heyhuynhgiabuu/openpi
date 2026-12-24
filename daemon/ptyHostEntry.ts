import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { withFileMutex } from './lockGuard'
import {
  MAX_IPC_LINE_BYTES,
  ptyHostRequestSchema,
  type PtyAttachment,
  type PtyHostFrame,
  PtyLimitError,
} from './ptyHostProtocol'
import { createNdjsonLineReader } from './ptyNdjson'
import { createLocalPtyBroker } from './ptyRegistry'
import { PtyRingBuffer } from './ptyRingBuffer'
import { assertPrivateParentDir, prepareSocketPath } from './ptySocketPath'

const DEFAULT_IDLE_EXIT_MS = 60_000
const DATA_CHUNK_CHARS = 16 * 1024
export const MAX_SOCKET_BUFFERED_BYTES = 4 * 1024 * 1024

interface AttachedEntry {
  readonly ptyId: string
  readonly att: PtyAttachment
  paused: boolean
  readonly pauseBuffer: PtyRingBuffer
}

function parseIdleMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_IDLE_EXIT_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 100 && n <= 3_600_000 ? Math.floor(n) : DEFAULT_IDLE_EXIT_MS
}

function sendFrame(socket: net.Socket, frame: PtyHostFrame): void {
  if (socket.destroyed || !socket.writable) return
  if (socket.writableLength > MAX_SOCKET_BUFFERED_BYTES) {
    socket.destroy()
    return
  }
  try {
    socket.write(`${JSON.stringify(frame)}\n`)
  } catch {}
}

function sendDataChunks(socket: net.Socket, attachId: number, ptyId: string, data: string): void {
  for (let i = 0; i < data.length; i += DATA_CHUNK_CHARS) {
    sendFrame(socket, { type: 'data', attachId, ptyId, data: data.slice(i, i + DATA_CHUNK_CHARS) })
  }
}

async function main(): Promise<void> {
  const socketPath = process.env.COCA_PTY_HOST_SOCKET?.trim()
  if (!socketPath || !path.isAbsolute(socketPath)) {
    throw new Error('COCA_PTY_HOST_SOCKET must be an absolute path')
  }
  const idleExitMs = parseIdleMs(process.env.COCA_PTY_HOST_IDLE_MS)
  assertPrivateParentDir(socketPath)

  const sockets = new Set<net.Socket>()
  const lockPath = `${socketPath}.lock`
  let idleTimer: NodeJS.Timeout | null = null
  let shuttingDown = false
  let server: net.Server | null = null

  const scheduleIdleCheck = (): void => {
    if (shuttingDown) return
    if (sockets.size > 0 || registry.liveCount() > 0) {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
      return
    }
    if (idleTimer) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (sockets.size === 0 && registry.liveCount() === 0) void shutdown(true)
    }, idleExitMs)
    idleTimer.unref()
  }

  const registry = createLocalPtyBroker(undefined, { onLiveCountChange: scheduleIdleCheck })

  const shutdown = (idleOnly: boolean): Promise<void> =>
    withFileMutex(lockPath, async (): Promise<boolean> => {
      if (shuttingDown) return false
      if (idleOnly && (sockets.size > 0 || registry.liveCount() > 0)) return false
      shuttingDown = true
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
      for (const sock of sockets) sock.destroy()
      sockets.clear()
      registry.killAll()
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
      try {
        const st = fs.lstatSync(socketPath)
        if (!st.isSymbolicLink() && st.isSocket()) fs.unlinkSync(socketPath)
      } catch {}
      return true
    })
      .then((shouldExit) => {
        if (shouldExit) process.exit(0)
      })
      .catch((err: unknown) => {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
        if (code === 'ENOENT') {
          registry.killAll()
          server?.close()
          process.exit(0)
        }
        if (idleOnly) scheduleIdleCheck()
        else process.exit(1)
      })

  server = net.createServer((socket) => {
    if (shuttingDown) return void socket.destroy()
    sockets.add(socket)
    scheduleIdleCheck()
    const attachments = new Map<number, AttachedEntry>()
    let lineChain = Promise.resolve()

    const detachAll = (): void => {
      for (const entry of attachments.values()) {
        entry.pauseBuffer.clear()
        entry.att.detach()
      }
      attachments.clear()
      sockets.delete(socket)
      scheduleIdleCheck()
    }
    socket.once('close', detachAll)
    socket.once('error', () => socket.destroy())

    const handleLine = async (line: string): Promise<void> => {
      if (socket.destroyed) return
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        socket.destroy()
        return
      }
      const parsed = ptyHostRequestSchema.safeParse(raw)
      if (!parsed.success) {
        socket.destroy()
        return
      }
      const req = parsed.data
      try {
        if (req.type === 'ping') {
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { pong: true } })
        } else if (req.type === 'list') {
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: await registry.list() })
        } else if (req.type === 'create') {
          const info = await registry.create({ cwd: req.cwd, cols: req.cols, rows: req.rows })
          scheduleIdleCheck()
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: info })
        } else if (req.type === 'attach') {
          const prev = attachments.get(req.attachId)
          if (prev) {
            prev.pauseBuffer.clear()
            prev.att.detach()
            attachments.delete(req.attachId)
          }
          const att = await registry.attach(req.ptyId)
          if (!att) return sendFrame(socket, { type: 'res', id: req.id, ok: true, data: null })
          if (socket.destroyed) return att.detach()
          const item: AttachedEntry = {
            ptyId: req.ptyId,
            att,
            paused: false,
            pauseBuffer: new PtyRingBuffer(),
          }
          attachments.set(req.attachId, item)
          att.onData((data) => {
            if (item.paused) item.pauseBuffer.push(data)
            else sendDataChunks(socket, req.attachId, req.ptyId, data)
          })
          att.onExit((code) => {
            if (item.pauseBuffer.byteLength() > 0) {
              const tail = item.pauseBuffer.snapshot()
              item.pauseBuffer.clear()
              item.paused = false
              sendDataChunks(socket, req.attachId, req.ptyId, tail)
            }
            sendFrame(socket, { type: 'exit', attachId: req.attachId, ptyId: req.ptyId, code })
            att.detach()
            attachments.delete(req.attachId)
            scheduleIdleCheck()
          })
          sendFrame(socket, {
            type: 'res',
            id: req.id,
            ok: true,
            data: {
              ptyId: att.ptyId,
              scrollback: att.scrollback,
              alive: att.alive,
              exitCode: att.exitCode,
            },
          })
        } else if (req.type === 'detach') {
          const entry = attachments.get(req.attachId)
          entry?.pauseBuffer.clear()
          entry?.att.detach()
          attachments.delete(req.attachId)
          sendFrame(socket, {
            type: 'res',
            id: req.id,
            ok: true,
            data: { detached: Boolean(entry) },
          })
        } else if (req.type === 'pause') {
          const entry = attachments.get(req.attachId)
          if (entry) {
            entry.paused = true
            entry.att.pause()
          }
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.type === 'resume') {
          const entry = attachments.get(req.attachId)
          if (entry) {
            entry.paused = false
            if (entry.pauseBuffer.byteLength() > 0) {
              const buffered = entry.pauseBuffer.snapshot()
              entry.pauseBuffer.clear()
              sendDataChunks(socket, req.attachId, entry.ptyId, buffered)
            }
            if (!socket.destroyed) entry.att.resume()
          }
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.type === 'write') {
          attachments.get(req.attachId)?.att.write(req.data)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.type === 'resize') {
          attachments.get(req.attachId)?.att.resize(req.cols, req.rows)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.type === 'kill') {
          const killed = await registry.kill(req.ptyId)
          for (const [id, e] of [...attachments]) {
            if (e.ptyId === req.ptyId) {
              e.pauseBuffer.clear()
              e.att.detach()
              attachments.delete(id)
            }
          }
          scheduleIdleCheck()
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { killed } })
        }
      } catch (err) {
        const code = err instanceof PtyLimitError ? 'pty_limit' : 'pty_error'
        sendFrame(socket, {
          type: 'res',
          id: req.id,
          ok: false,
          code,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    const readChunk = createNdjsonLineReader({
      maxLineBytes: MAX_IPC_LINE_BYTES,
      onLine: (line) => {
        lineChain = lineChain.then(() => handleLine(line))
      },
      onOverflow: () => socket.destroy(),
    })
    socket.on('data', readChunk)
  })

  await withFileMutex(lockPath, async () => {
    await prepareSocketPath(socketPath)
    await new Promise<void>((resolve, reject) => {
      if (!server) return reject(new Error('PTY host server missing'))
      const prevUmask = process.umask(0o077)
      const onError = (err: Error): void => (process.umask(prevUmask), reject(err))
      server.once('error', onError)
      server.listen(socketPath, () => {
        server?.off('error', onError)
        process.umask(prevUmask)
        try {
          fs.chmodSync(socketPath, 0o600)
          resolve()
        } catch (err) {
          reject(err)
        }
      })
    })
  })

  process.once('SIGTERM', () => void shutdown(false))
  process.once('SIGINT', () => void shutdown(false))
  scheduleIdleCheck()
}

main().catch((err) => {
  process.stderr.write(`[coca:pty-host] ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
