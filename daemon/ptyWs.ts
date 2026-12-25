import type { IncomingMessage } from 'node:http'
import { createRequire } from 'node:module'
import type { Duplex } from 'node:stream'
import type { WebSocketServer as WsServerType } from 'ws'
import {
  checkServerHost,
  checkServerOrigin,
  type BoundServerState,
} from '../server/remote/serverBind'
import { ptyIdSchema, type PtyAttachment, type PtyBroker } from './ptyHostProtocol'
import { spawnDaemonPty } from './ptyManager'
import { attachPtySession, type ActivePtySession } from './ptyWsSession'
import { TicketStore, type MintedTicket } from './ticketStore'

// Load Node's CJS entry explicitly so Vite/Vitest `browser` export conditions never pick `ws/browser.js`.
const nodeRequire = createRequire(import.meta.url)
const { WebSocketServer } = nodeRequire('ws') as typeof import('ws')

export const PTY_WS_PATH = '/api/pty/ws'
const PTY_ATTACH_WS_RE = /^\/api\/v1\/pty\/([^/]+)\/attach$/
const MAX_WS_PAYLOAD_BYTES = 64 * 1024
const MAX_PTYS_PER_DEVICE = 4
const MAX_GLOBAL_PTYS = 16

export type PtyTicketPayload =
  | {
      readonly mode?: 'spawn'
      readonly cwd: string
      readonly cols: number
      readonly rows: number
    }
  | {
      readonly mode: 'attach'
      readonly ptyId: string
      readonly cwd: string
    }

export interface PtyWsServerDeps {
  readonly isControlEnabled: () => boolean
  readonly isDeviceActive: (deviceId: number) => Promise<boolean>
  readonly canDeviceMutate?: (deviceId: number) => Promise<boolean>
  readonly authorizeCwd: (cwd: string) => Promise<string | null>
  readonly broker?: PtyBroker
  readonly trustProxy?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly socketPath?: string
  readonly heartbeatMs?: number
  readonly idleTimeoutMs?: number
  readonly spawnPty?: typeof spawnDaemonPty
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.destroy()
  }
}

export class PtyWsServer {
  private readonly wss: WsServerType = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    perMessageDeflate: false,
  })
  private readonly tickets = new TicketStore<PtyTicketPayload>()
  private readonly sessions = new Set<ActivePtySession>()
  private readonly slotsByDevice = new Map<number, number>()
  private activeSlots = 0
  private closed = false
  private readonly spawnPty: typeof spawnDaemonPty

  constructor(private readonly deps: PtyWsServerDeps) {
    this.spawnPty = deps.spawnPty ?? spawnDaemonPty
  }

  mintTicket(deviceId: number, payload: PtyTicketPayload): MintedTicket {
    return this.tickets.mint(deviceId, payload)
  }

  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    state: BoundServerState
  ): void {
    // Prevent EPIPE / ECONNRESET on raw upgrade sockets from crashing the daemon.
    socket.on('error', () => undefined)
    void this.processUpgrade(request, socket, head, state).catch(() => {
      rejectUpgrade(socket, 500, 'Internal Server Error')
    })
  }

  private async processUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    state: BoundServerState
  ): Promise<void> {
    if (request.method !== 'GET') {
      rejectUpgrade(socket, 405, 'Method Not Allowed')
      return
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(request.url ?? '/', 'http://localhost')
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    let attachPtyId: string | null = null
    if (parsedUrl.pathname !== PTY_WS_PATH) {
      const m = PTY_ATTACH_WS_RE.exec(parsedUrl.pathname)
      if (!m?.[1]) {
        rejectUpgrade(socket, 404, 'Not Found')
        return
      }
      let decodedId: string
      try {
        decodedId = decodeURIComponent(m[1])
      } catch {
        rejectUpgrade(socket, 400, 'Bad Request')
        return
      }
      if (!ptyIdSchema.safeParse(decodedId).success) {
        rejectUpgrade(socket, 400, 'Bad Request')
        return
      }
      attachPtyId = decodedId
    }
    const ticketParams = parsedUrl.searchParams.getAll('ticket')
    if (ticketParams.length !== 1) {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    const originOpts = state.listener
      ? {
          trustProxy: state.listener.trustProxy,
          allowedOrigins: state.listener.allowedOrigins,
          socketPath: state.listener.isUnixSocket ? '<unix>' : undefined,
        }
      : {
          trustProxy: this.deps.trustProxy,
          allowedOrigins: this.deps.allowedOrigins,
          socketPath: this.deps.socketPath,
        }
    if (checkServerHost(originOpts, request, state) !== null) {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }
    if (checkServerOrigin(originOpts, request, state) !== null) {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }

    // Consume synchronously before any await or control check to prevent replay races.
    const consumed = this.tickets.consume(ticketParams[0] ?? '')
    if (!consumed) {
      rejectUpgrade(socket, 401, 'Unauthorized')
      return
    }
    if (this.closed || !this.deps.isControlEnabled()) {
      rejectUpgrade(
        socket,
        this.closed ? 503 : 403,
        this.closed ? 'Service Unavailable' : 'Forbidden'
      )
      return
    }
    const releaseSlot = this.tryReserveSlot(consumed.deviceId)
    if (!releaseSlot) {
      rejectUpgrade(socket, 429, 'Too Many Requests')
      return
    }

    let attached = false
    let preAttached: PtyAttachment | undefined
    try {
      if (attachPtyId !== null) {
        if (consumed.payload.mode !== 'attach' || consumed.payload.ptyId !== attachPtyId) {
          rejectUpgrade(socket, 403, 'Forbidden')
          return
        }
      } else if (consumed.payload.mode === 'attach') {
        rejectUpgrade(socket, 403, 'Forbidden')
        return
      }
      if (!(await this.checkAccess(consumed.deviceId, socket))) return
      const authorizedCwd = await this.deps.authorizeCwd(consumed.payload.cwd)
      if (!authorizedCwd || socket.destroyed) {
        rejectUpgrade(socket, 403, 'Forbidden')
        return
      }
      if (attachPtyId !== null) {
        if (!this.deps.broker) {
          rejectUpgrade(socket, 503, 'Service Unavailable')
          return
        }
        const maybeAtt = await this.deps.broker.attach(attachPtyId)
        if (!maybeAtt) {
          rejectUpgrade(socket, 404, 'Not Found')
          return
        }
        preAttached = maybeAtt
      }
      // Re-check revocation, role, and shutdown right after async authorizeCwd/attach with zero awaits before handleUpgrade.
      if (!(await this.checkAccess(consumed.deviceId, socket))) return
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        attached = true
        attachPtySession({
          ws,
          deviceId: consumed.deviceId,
          cwd: authorizedCwd,
          payload: consumed.payload,
          releaseSlot,
          spawnPty: this.spawnPty,
          broker: this.deps.broker,
          preAttached,
          isDeviceActive: this.deps.isDeviceActive,
          canDeviceMutate: this.deps.canDeviceMutate,
          heartbeatMs: this.deps.heartbeatMs,
          idleTimeoutMs: this.deps.idleTimeoutMs,
          onRegister: (s) => this.sessions.add(s),
          onDispose: (s) => this.sessions.delete(s),
        })
      })
    } finally {
      if (!attached) {
        preAttached?.detach()
        releaseSlot()
      }
    }
  }

  activeSessionCount(): number {
    return this.sessions.size
  }

  dropDevice(deviceId: number): void {
    this.tickets.dropDevice(deviceId)
    for (const session of [...this.sessions]) {
      if (session.deviceId === deviceId) session.cleanup()
    }
  }

  clearTickets(): void {
    this.tickets.clear()
  }

  closeAll(): void {
    this.closed = true
    this.tickets.clear()
    for (const session of [...this.sessions]) session.cleanup()
    this.wss.close()
  }

  private async checkAccess(deviceId: number, socket: Duplex): Promise<boolean> {
    const active = await this.deps.isDeviceActive(deviceId).catch(() => false)
    if (!active || socket.destroyed) {
      rejectUpgrade(socket, 401, 'Unauthorized')
      return false
    }
    if (this.deps.canDeviceMutate) {
      const ok = await this.deps.canDeviceMutate(deviceId).catch(() => false)
      if (!ok || socket.destroyed) {
        rejectUpgrade(socket, 403, 'Forbidden')
        return false
      }
    }
    if (this.closed || !this.deps.isControlEnabled()) {
      rejectUpgrade(
        socket,
        this.closed ? 503 : 403,
        this.closed ? 'Service Unavailable' : 'Forbidden'
      )
      return false
    }
    return true
  }

  private tryReserveSlot(deviceId: number): (() => void) | null {
    const devCount = this.slotsByDevice.get(deviceId) ?? 0
    if (devCount >= MAX_PTYS_PER_DEVICE || this.activeSlots >= MAX_GLOBAL_PTYS) return null
    this.slotsByDevice.set(deviceId, devCount + 1)
    this.activeSlots += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.activeSlots = Math.max(0, this.activeSlots - 1)
      const next = (this.slotsByDevice.get(deviceId) ?? 1) - 1
      if (next <= 0) this.slotsByDevice.delete(deviceId)
      else this.slotsByDevice.set(deviceId, next)
    }
  }
}
