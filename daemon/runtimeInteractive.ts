import type { IncomingMessage } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { RemoteAuth } from '../electron/remote/auth'
import type { BoundServerState } from '../electron/remote/serverBind'
import type { RemoteTicketRouteOptions } from '../electron/remote/serverTickets'
import { MAX_IMAGE_FILE_BYTES } from '../src/lib/attachedImages'
import { promptImageMimeTypeSchema } from '../src/lib/ipc'
import { PtyWsServer } from './ptyWs'
import { resolveAuthorizedCwd, resolveAuthorizedCwdOrNull } from './rpc/authorizedCwd'
import { RpcError } from './rpc/types'
import { handleUploadPutStream } from './uploadHttp'
import { DaemonUploadStore } from './uploadStore'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

const ptyTicketSchema = z
  .object({
    cwd: z.string().min(1),
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(500),
  })
  .strict()

const uploadTicketSchema = z
  .object({
    cwd: z.string().min(1),
    fileName: z.string().min(1).max(255),
    mimeType: promptImageMimeTypeSchema,
    size: z.number().int().min(1).max(MAX_IMAGE_FILE_BYTES),
  })
  .strict()

export interface InteractiveDaemonOptions {
  readonly dataDir: string
  readonly auth: RemoteAuth
  readonly sessionIndex: SessionIndexStore
  readonly getDb: () => SqliteDatabase | undefined
  readonly isControlEnabled: () => boolean
  readonly trustProxy?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly socketPath?: string
}

export interface InteractiveDaemonHandles {
  readonly ptyWs: PtyWsServer
  readonly uploads: DaemonUploadStore
  readonly ticketRoutes: RemoteTicketRouteOptions
  readonly handleUpgrade: (
    request: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
    state: BoundServerState
  ) => void
  dropDevice(deviceId: number): void
  closeAll(): void
}

function errorResponse(err: unknown): { status: number; body: unknown } {
  if (err instanceof RpcError) {
    return { status: err.status, body: { error: err.code, message: err.message } }
  }
  return { status: 500, body: { error: 'internal' } }
}

/**
 * Bundles interactive PTY WebSocket and streaming image upload state for `openpi-daemon`
 * so `daemon/runtime.ts` stays concise and shutdown ordering stays explicit.
 */
export function createInteractiveDaemonHandles(
  options: InteractiveDaemonOptions
): InteractiveDaemonHandles {
  const cwdDeps = () => ({
    dataDir: options.dataDir,
    sessionIndex: options.sessionIndex,
    db: options.getDb(),
  })
  const isDeviceActive = (deviceId: number) => options.auth.isDeviceActive(deviceId)
  const uploads = new DaemonUploadStore({ dataDir: options.dataDir })
  const ptyWs = new PtyWsServer({
    isControlEnabled: options.isControlEnabled,
    isDeviceActive,
    authorizeCwd: (cwd) => resolveAuthorizedCwdOrNull(cwdDeps(), cwd),
    trustProxy: options.trustProxy,
    allowedOrigins: options.allowedOrigins,
    socketPath: options.socketPath,
  })

  const ticketRoutes: RemoteTicketRouteOptions = {
    async mintPtyTicket(deviceId, rawBody) {
      if (!options.isControlEnabled()) {
        return { status: 403, body: { error: 'control_disabled' } }
      }
      const parsed = ptyTicketSchema.safeParse(rawBody)
      if (!parsed.success) {
        return { status: 400, body: { error: 'invalid_request' } }
      }
      try {
        const authz = await resolveAuthorizedCwd(cwdDeps(), parsed.data.cwd)
        if (!options.isControlEnabled()) {
          return { status: 403, body: { error: 'control_disabled' } }
        }
        const minted = ptyWs.mintTicket(deviceId, {
          cwd: authz.cwd,
          cols: parsed.data.cols,
          rows: parsed.data.rows,
        })
        return { status: 200, body: { ok: true, ...minted } }
      } catch (err) {
        return errorResponse(err)
      }
    },

    async mintUploadTicket(deviceId, rawBody) {
      if (!options.isControlEnabled()) {
        return { status: 403, body: { error: 'control_disabled' } }
      }
      const parsed = uploadTicketSchema.safeParse(rawBody)
      if (!parsed.success) {
        return { status: 400, body: { error: 'invalid_request' } }
      }
      try {
        const authz = await resolveAuthorizedCwd(cwdDeps(), parsed.data.cwd)
        if (!options.isControlEnabled()) {
          return { status: 403, body: { error: 'control_disabled' } }
        }
        const maxBytes = Math.min(parsed.data.size, MAX_IMAGE_FILE_BYTES)
        const minted = uploads.mintTicket(deviceId, {
          cwd: authz.cwd,
          rootCwd: authz.rootCwd,
          mimeType: parsed.data.mimeType,
          maxBytes,
        })
        return {
          status: 200,
          body: {
            ok: true,
            ticket: minted.ticket,
            uploadUrl: `/api/uploads/${minted.ticket}`,
            expiresAt: minted.expiresAt,
            ttlSeconds: minted.ttlSeconds,
            maxBytes,
          },
        }
      } catch (err) {
        return errorResponse(err)
      }
    },

    handleUploadPut(ticket, request, response) {
      return handleUploadPutStream(
        { uploads, isControlEnabled: options.isControlEnabled, isDeviceActive },
        ticket,
        request,
        response
      )
    },
  }

  return {
    ptyWs,
    uploads,
    ticketRoutes,
    handleUpgrade: (request, socket, head, state) =>
      ptyWs.handleUpgrade(request, socket, head, state),
    dropDevice: (deviceId) => {
      ptyWs.dropDevice(deviceId)
      uploads.dropDevice(deviceId)
    },
    closeAll: () => {
      ptyWs.closeAll()
      uploads.clear()
    },
  }
}
