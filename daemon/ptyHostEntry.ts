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

const DEFAULT_IDLE_EXIT_MS = 60_000
const STALE_PROBE_MS = 300
const DATA_CHUNK_CHARS = 16 * 1024

interface AttachedEntry {
  readonly ptyId: string
  readonly att: PtyAttachment
}

function parseIdleMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_IDLE_EXIT_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 100 && n <= 3_600_000 ? Math.floor(n) : DEFAULT_IDLE_EXIT_MS
}

function assertPrivateParentDir(socketPath: string): void {
  const dir = path.dirname(socketPath)
  const stat = fs.lstatSync(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Invalid PTY dir: ${dir}`)
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) throw new Error(`Unowned PTY dir: ${dir}`)
  if ((stat.mode & 0o077) !== 0) throw new Error(`PTY host parent dir must be 0700: ${dir}`)
}

function isSocketLive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = net.createConnection(socketPath)
    const timer = setTimeout(() => {
      client.destroy()
      resolve(true)
    }, STALE_PROBE_MS)
    timer.unref()
    client.once('connect', () => {
      clearTimeout(timer)
      client.destroy()
      resolve(true)
    })
    client.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(err.code !== 'ECONNREFUSED' && err.code !== 'ENOENT')
    })
  })
}

async function prepareSocketPath(socketPath: string): Promise<void> {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(socketPath)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return
    throw err
  }
  if (stat.isSymbolicLink() || !stat.isSocket()) throw new Error(`Non-socket file: ${socketPath}`)
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) throw new Error(`Unowned socket: ${socketPath}`)
  if (await isSocketLive(socketPath)) throw new Error(`PTY host socket live: ${socketPath}`)
  fs.unlinkSync(socketPath)
}

function sendFrame(socket: net.Socket, frame: PtyHostFrame): void {
  if (socket.destroyed || !socket.writable) return
  try {
    socket.write(`${JSON.stringify(frame)}\n`)
  } catch {}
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
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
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
    sockets.add(socket)
    scheduleIdleCheck()
    const attachments = new Map<number, AttachedEntry>()
    let lineChain = Promise.resolve()

    const detachAll = (): void => {
      for (const entry of attachments.values()) entry.att.detach()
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
        if (req.op === 'ping')
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { pong: true } })
        else if (req.op === 'list')
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: await registry.list() })
        else if (req.op === 'create') {
          const info = await registry.create({ cwd: req.cwd, cols: req.cols, rows: req.rows })
          scheduleIdleCheck()
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: info })
        } else if (req.op === 'attach') {
          attachments.get(req.attachId)?.att.detach()
          attachments.delete(req.attachId)
          const att = await registry.attach(req.ptyId)
          if (!att) return sendFrame(socket, { type: 'res', id: req.id, ok: true, data: null })
          if (socket.destroyed) return att.detach()
          attachments.set(req.attachId, { ptyId: req.ptyId, att })
          att.onData((data) => {
            for (let i = 0; i < data.length; i += DATA_CHUNK_CHARS) {
              sendFrame(socket, {
                type: 'data',
                attachId: req.attachId,
                ptyId: req.ptyId,
                data: data.slice(i, i + DATA_CHUNK_CHARS),
              })
            }
          })
          att.onExit((code) => {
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
        } else if (req.op === 'detach') {
          const entry = attachments.get(req.attachId)
          entry?.att.detach()
          attachments.delete(req.attachId)
          sendFrame(socket, {
            type: 'res',
            id: req.id,
            ok: true,
            data: { detached: Boolean(entry) },
          })
        } else if (req.op === 'write') {
          attachments.get(req.attachId)?.att.write(req.data)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.op === 'resize') {
          attachments.get(req.attachId)?.att.resize(req.cols, req.rows)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.op === 'kill') {
          const killed = await registry.kill(req.ptyId)
          for (const [id, e] of [...attachments]) {
            if (e.ptyId === req.ptyId) {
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
