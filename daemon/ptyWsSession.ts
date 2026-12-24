import type { WebSocket } from 'ws'
import { z } from 'zod'
import type { ManagedPty, spawnDaemonPty } from './ptyManager'
import type { PtyTicketPayload } from './ptyWs'

const SERVER_CHUNK_CHARS = 16 * 1024
const HIGH_WATER_BYTES = 1024 * 1024
const RESUME_WATER_BYTES = 256 * 1024
const KILL_WATER_BYTES = 4 * 1024 * 1024
const MAX_PAUSE_MS = 10_000
const DRAIN_POLL_MS = 100
const HEARTBEAT_INTERVAL_MS = 30_000
const IDLE_TIMEOUT_MS = 30 * 60_000
const EXIT_CLOSE_GRACE_MS = 500

const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('data'), data: z.string().max(32_768) }).strict(),
  z
    .object({
      type: z.literal('resize'),
      cols: z.number().int().min(1).max(500),
      rows: z.number().int().min(1).max(500),
    })
    .strict(),
  z.object({ type: z.literal('close') }).strict(),
])

export interface ActivePtySession {
  readonly deviceId: number
  cleanup(): void
}

export interface AttachPtySessionOptions {
  readonly ws: WebSocket
  readonly deviceId: number
  readonly cwd: string
  readonly payload: PtyTicketPayload
  readonly releaseSlot: () => void
  readonly spawnPty: typeof spawnDaemonPty
  readonly isDeviceActive: (deviceId: number) => Promise<boolean>
  readonly canDeviceMutate?: (deviceId: number) => Promise<boolean>
  readonly heartbeatMs?: number
  readonly idleTimeoutMs?: number
  readonly onRegister: (session: ActivePtySession) => void
  readonly onDispose: (session: ActivePtySession) => void
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      // Socket closing.
    }
  }
}

export function attachPtySession(options: AttachPtySessionOptions): ActivePtySession {
  const { ws, deviceId, cwd, payload, releaseSlot } = options
  let ptyProc: ManagedPty | null = null
  let stopData: (() => void) | null = null
  let stopExit: (() => void) | null = null
  let drainTimer: NodeJS.Timeout | null = null
  let heartbeatTimer: NodeJS.Timeout | null = null
  let idleTimer: NodeJS.Timeout | null = null
  let exitGraceTimer: NodeJS.Timeout | null = null
  let pausedAt: number | null = null
  let awaitingPong = false
  let exited = false
  let cleaned = false

  const stopTimersAndPty = (): void => {
    if (drainTimer) {
      clearInterval(drainTimer)
      drainTimer = null
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    stopData?.()
    stopData = null
    stopExit?.()
    stopExit = null
    ptyProc?.kill()
    ptyProc = null
  }

  const session: ActivePtySession = {
    deviceId,
    cleanup: () => {
      if (cleaned) return
      cleaned = true
      options.onDispose(session)
      if (exitGraceTimer) {
        clearTimeout(exitGraceTimer)
        exitGraceTimer = null
      }
      stopTimersAndPty()
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
        try {
          ws.terminate()
        } catch {
          // Already closed.
        }
      }
      releaseSlot()
    },
  }
  options.onRegister(session)

  const gracefulClose = (code: number, reason: string): void => {
    if (cleaned || exited) return
    exited = true
    stopTimersAndPty()
    releaseSlot()
    if (ws.readyState === ws.OPEN) {
      try {
        ws.close(code, reason)
      } catch {
        session.cleanup()
        return
      }
      exitGraceTimer = setTimeout(() => session.cleanup(), EXIT_CLOSE_GRACE_MS)
      exitGraceTimer.unref()
      return
    }
    session.cleanup()
  }

  ws.on('pong', () => {
    awaitingPong = false
  })
  ws.on('close', () => session.cleanup())
  ws.on('error', () => session.cleanup())

  if (ws.readyState !== ws.OPEN) {
    session.cleanup()
    return session
  }

  const resetIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => session.cleanup(), options.idleTimeoutMs ?? IDLE_TIMEOUT_MS)
    idleTimer.unref()
  }
  resetIdle()

  try {
    ptyProc = options.spawnPty({ cwd, cols: payload.cols, rows: payload.rows })
  } catch {
    sendJson(ws, { type: 'error', message: 'Failed to start terminal shell' })
    gracefulClose(1011, 'spawn_failed')
    return session
  }
  if (cleaned) {
    ptyProc.kill()
    ptyProc = null
    return session
  }
  if (ws.readyState !== ws.OPEN) {
    session.cleanup()
    return session
  }

  const startDrainWatch = (): void => {
    if (drainTimer) return
    pausedAt = Date.now()
    ptyProc?.pause()
    drainTimer = setInterval(() => {
      if (cleaned) return
      if (
        ws.bufferedAmount > KILL_WATER_BYTES ||
        (pausedAt !== null && Date.now() - pausedAt > MAX_PAUSE_MS)
      ) {
        session.cleanup()
        return
      }
      if (ws.bufferedAmount < RESUME_WATER_BYTES) {
        if (drainTimer) clearInterval(drainTimer)
        drainTimer = null
        pausedAt = null
        ptyProc?.resume()
      }
    }, DRAIN_POLL_MS)
    drainTimer.unref()
  }

  stopData = ptyProc.onData((data) => {
    if (cleaned) return
    resetIdle()
    for (let i = 0; i < data.length; i += SERVER_CHUNK_CHARS) {
      sendJson(ws, { type: 'data', data: data.slice(i, i + SERVER_CHUNK_CHARS) })
      if (ws.bufferedAmount > KILL_WATER_BYTES) {
        session.cleanup()
        return
      }
      if (ws.bufferedAmount > HIGH_WATER_BYTES) startDrainWatch()
    }
  })

  stopExit = ptyProc.onExit((code) => {
    if (cleaned || exited) return
    sendJson(ws, { type: 'exit', code })
    gracefulClose(1000, 'pty_exit')
  })

  ws.on('message', (raw, isBinary) => {
    if (cleaned || exited) return
    if (isBinary) {
      gracefulClose(1003, 'unsupported_data')
      return
    }
    resetIdle()
    let decoded: unknown
    try {
      decoded = JSON.parse(raw.toString('utf8'))
    } catch {
      gracefulClose(1008, 'invalid_json')
      return
    }
    const parsed = clientMessageSchema.safeParse(decoded)
    if (!parsed.success) {
      gracefulClose(1008, 'invalid_message')
      return
    }
    if (parsed.data.type === 'data') {
      ptyProc?.write(parsed.data.data)
    } else if (parsed.data.type === 'resize') {
      ptyProc?.resize(parsed.data.cols, parsed.data.rows)
    } else {
      gracefulClose(1000, 'closed')
    }
  })

  heartbeatTimer = setInterval(() => {
    if (cleaned) return
    if (awaitingPong) {
      session.cleanup()
      return
    }
    awaitingPong = true
    try {
      ws.ping()
    } catch {
      session.cleanup()
      return
    }
    void options
      .isDeviceActive(deviceId)
      .then(async (active) => {
        if (!active) return false
        return options.canDeviceMutate ? options.canDeviceMutate(deviceId) : true
      })
      .then((allowed) => {
        if (!allowed && !cleaned) session.cleanup()
      })
      .catch(() => {
        if (!cleaned) session.cleanup()
      })
  }, options.heartbeatMs ?? HEARTBEAT_INTERVAL_MS)
  heartbeatTimer.unref()

  return session
}
