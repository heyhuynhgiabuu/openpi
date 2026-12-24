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
import { createLocalPtyBroker } from './ptyRegistry'

const DEFAULT_IDLE_EXIT_MS = 60_000
const STALE_PROBE_MS = 300
const DATA_CHUNK_CHARS = 16 * 1024

function parseIdleMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_IDLE_EXIT_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 100 && n <= 3_600_000 ? Math.floor(n) : DEFAULT_IDLE_EXIT_MS
}

function assertPrivateParentDir(socketPath: string): void {
  const dir = path.dirname(socketPath)
  const stat = fs.lstatSync(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`PTY host parent directory must be a real directory: ${dir}`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`PTY host parent directory must be owned by current user: ${dir}`)
  }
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
  if (stat.isSymbolicLink() || !stat.isSocket()) {
    throw new Error(`Refusing to overwrite non-socket file: ${socketPath}`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`Refusing to overwrite socket owned by another user: ${socketPath}`)
  }
  if (await isSocketLive(socketPath)) {
    throw new Error(`PTY host socket already live: ${socketPath}`)
  }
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

  const registry = createLocalPtyBroker()
  const sockets = new Set<net.Socket>()
  const lockPath = `${socketPath}.lock`
  let idleTimer: NodeJS.Timeout | null = null
  let shuttingDown = false
  let server: net.Server | null = null

  const shutdown = (): void => {
    if (shuttingDown) return
    shuttingDown = true
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    for (const sock of sockets) sock.destroy()
    sockets.clear()
    registry.killAll()
    const finish = (): void => {
      try {
        const st = fs.lstatSync(socketPath)
        if (!st.isSymbolicLink() && st.isSocket()) fs.unlinkSync(socketPath)
      } catch {}
      process.exit(0)
    }
    if (server) server.close(finish)
    else finish()
  }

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
      if (sockets.size === 0 && registry.liveCount() === 0) shutdown()
    }, idleExitMs)
    idleTimer.unref()
  }

  server = net.createServer((socket) => {
    sockets.add(socket)
    scheduleIdleCheck()
    const attachments = new Map<string, PtyAttachment>()
    let buffered = ''
    let lineChain = Promise.resolve()

    const detachAll = (): void => {
      for (const att of attachments.values()) att.detach()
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
        if (req.op === 'ping') {
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { pong: true } })
        } else if (req.op === 'list') {
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: await registry.list() })
        } else if (req.op === 'create') {
          const info = await registry.create({ cwd: req.cwd, cols: req.cols, rows: req.rows })
          scheduleIdleCheck()
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: info })
        } else if (req.op === 'attach') {
          attachments.get(req.ptyId)?.detach()
          attachments.delete(req.ptyId)
          const att = await registry.attach(req.ptyId)
          if (!att) {
            sendFrame(socket, { type: 'res', id: req.id, ok: true, data: null })
            return
          }
          attachments.set(req.ptyId, att)
          att.onData((data) => {
            for (let i = 0; i < data.length; i += DATA_CHUNK_CHARS) {
              sendFrame(socket, {
                type: 'data',
                ptyId: req.ptyId,
                data: data.slice(i, i + DATA_CHUNK_CHARS),
              })
            }
          })
          att.onExit((code) => {
            sendFrame(socket, { type: 'exit', ptyId: req.ptyId, code })
            att.detach()
            attachments.delete(req.ptyId)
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
          const att = attachments.get(req.ptyId)
          att?.detach()
          attachments.delete(req.ptyId)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { detached: Boolean(att) } })
        } else if (req.op === 'write') {
          attachments.get(req.ptyId)?.write(req.data)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.op === 'resize') {
          attachments.get(req.ptyId)?.resize(req.cols, req.rows)
          sendFrame(socket, { type: 'res', id: req.id, ok: true, data: { ok: true } })
        } else if (req.op === 'kill') {
          const killed = await registry.kill(req.ptyId)
          attachments.get(req.ptyId)?.detach()
          attachments.delete(req.ptyId)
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

    socket.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8')
      if (Buffer.byteLength(buffered, 'utf8') > MAX_IPC_LINE_BYTES) {
        socket.destroy()
        return
      }
      for (;;) {
        const nl = buffered.indexOf('\n')
        if (nl === -1) break
        const line = buffered.slice(0, nl).trim()
        buffered = buffered.slice(nl + 1)
        if (line.length > 0) lineChain = lineChain.then(() => handleLine(line))
      }
    })
  })

  await withFileMutex(lockPath, async () => {
    await prepareSocketPath(socketPath)
    await new Promise<void>((resolve, reject) => {
      if (!server) {
        reject(new Error('PTY host server missing'))
        return
      }
      const prevUmask = process.umask(0o077)
      const restoreUmask = () => process.umask(prevUmask)
      const onError = (err: Error): void => {
        restoreUmask()
        reject(err)
      }
      server.once('error', onError)
      server.listen(socketPath, () => {
        server?.off('error', onError)
        restoreUmask()
        try {
          fs.chmodSync(socketPath, 0o600)
          resolve()
        } catch (err) {
          reject(err)
        }
      })
    })
  })

  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  scheduleIdleCheck()
}

main().catch((err) => {
  process.stderr.write(`[coca:pty-host] ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
