import type { WebSocket } from 'ws'
import { z } from 'zod'
import type { PtyAttachment, PtyBroker } from './ptyHostProtocol'
import type { spawnDaemonPty } from './ptyManager'
import {
  wrapAttachmentPtyTarget,
  wrapManagedPtyTarget,
  type PtyStreamTarget,
} from './ptyStreamTarget'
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
  z.object({ type: z.literal('detach') }).strict(),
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
  readonly broker?: PtyBroker
  readonly preAttached?: PtyAttachment
  readonly isDeviceActive: (deviceId: number) => Promise<boolean>
  readonly canDeviceMutate?: (deviceId: number) => Promise<boolean>
  readonly heartbeatMs?: number
  readonly idleTimeoutMs?: number
  readonly onRegister: (session: ActivePtySession) => void
  readonly onDispose: (session: ActivePtySession) => void
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState !== ws.OPEN) return
  try {
    ws.send(JSON.stringify(payload))
  } catch {
    // Socket closing.
  }
}

export function attachPtySession(options: AttachPtySessionOptions): ActivePtySession {
  const { ws, deviceId, cwd, payload, releaseSlot, preAttached } = options
  let target: PtyStreamTarget | null = null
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

  const stopTimersAndTarget = (killExplicit: boolean): void => {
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
    if (killExplicit) target?.killExplicit()
    else target?.closeOnDisconnect()
    target = null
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
      stopTimersAndTarget(false)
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

  const gracefulClose = (code: number, reason: string, killExplicit = false): void => {
    if (cleaned || exited) return
    exited = true
    stopTimersAndTarget(killExplicit)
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
    preAttached?.detach()
    session.cleanup()
    return session
  }

  const resetIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => session.cleanup(), options.idleTimeoutMs ?? IDLE_TIMEOUT_MS)
    idleTimer.unref()
  }
  resetIdle()

  if (preAttached) {
    target = wrapAttachmentPtyTarget(preAttached, options.broker)
  } else {
    try {
      const cols = payload.mode === 'attach' ? 80 : payload.cols
      const rows = payload.mode === 'attach' ? 24 : payload.rows
      target = wrapManagedPtyTarget(options.spawnPty({ cwd, cols, rows }))
    } catch {
      sendJson(ws, { type: 'error', message: 'Failed to start terminal shell' })
      gracefulClose(1011, 'spawn_failed')
      return session
    }
  }
  if (cleaned) {
    target.closeOnDisconnect()
    target = null
    return session
  }

  const startDrainWatch = (): void => {
    if (drainTimer) return
    pausedAt = Date.now()
    target?.pause()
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
        target?.resume()
      }
    }, DRAIN_POLL_MS)
    drainTimer.unref()
  }

  const pushOutput = (data: string): boolean => {
    for (let i = 0; i < data.length; i += SERVER_CHUNK_CHARS) {
      sendJson(ws, { type: 'data', data: data.slice(i, i + SERVER_CHUNK_CHARS) })
      if (ws.bufferedAmount > KILL_WATER_BYTES) {
        session.cleanup()
        return false
      }
      if (ws.bufferedAmount > HIGH_WATER_BYTES) startDrainWatch()
    }
    return true
  }

  if (preAttached && preAttached.scrollback.length > 0) {
    if (!pushOutput(preAttached.scrollback)) return session
  }

  stopData = target.onData((data) => {
    if (cleaned) return
    resetIdle()
    pushOutput(data)
  })
  if (cleaned) return session

  if (preAttached && !preAttached.alive) {
    sendJson(ws, { type: 'exit', code: preAttached.exitCode ?? 0 })
    gracefulClose(1000, 'pty_exit')
    return session
  }

  stopExit = target.onExit((code) => {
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
    if (parsed.data.type === 'data') target?.write(parsed.data.data)
    else if (parsed.data.type === 'resize') target?.resize(parsed.data.cols, parsed.data.rows)
    else if (parsed.data.type === 'detach') gracefulClose(1000, 'detached', false)
    else gracefulClose(1000, 'closed', true)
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
