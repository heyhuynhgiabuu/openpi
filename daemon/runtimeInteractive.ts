import type { IncomingMessage } from 'node:http'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import type { RemoteAuth } from '../server/remote/auth'
import type { BoundServerState } from '../server/remote/serverBind'
import type { RemoteTicketRouteOptions } from '../server/remote/serverTickets'
import { MAX_IMAGE_FILE_BYTES } from '../src/lib/attachedImages'
import { promptImageMimeTypeSchema } from '../src/lib/ipc'
import {
  ATTACHMENT_MAX_FILE_BYTES,
  attachmentTicketRequestSchema,
} from '../src/lib/ipc/attachments'
import { isRemoteWorkspaceKey } from '../src/lib/workspaceLocation'
import { isBlockedAttachmentFile } from './attachmentMime'
import { handleAttachmentPutStream } from './attachmentHttp'
import { ConversationAttachmentStore } from './attachmentStore'
import { createDetachedPtyBroker } from './ptyHostClient'
import { ptyIdSchema, type PtyBroker } from './ptyHostProtocol'
import { PtyWsServer } from './ptyWs'
import { resolveAuthorizedCwd, resolveAuthorizedCwdOrNull } from './rpc/authorizedCwd'
import { buildPtyRpcMethods } from './rpc/ptyMethods'
import { RpcError, type RpcMethodSpec } from './rpc/types'
import { handleUploadPutStream } from './uploadHttp'
import { DaemonUploadStore } from './uploadStore'
import type { SessionIndexStore } from '../server/session/sessionIndex'

const ptyTicketSchema = z.union([
  z
    .object({
      cwd: z.string().min(1),
      cols: z.number().int().min(1).max(500),
      rows: z.number().int().min(1).max(500),
    })
    .strict(),
  z.object({ ptyId: ptyIdSchema }).strict(),
])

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
  readonly attachmentStore?: ConversationAttachmentStore
  readonly getDb: () => SqliteDatabase | undefined
  readonly isControlEnabled: () => boolean
  readonly ptyBroker?: PtyBroker
  readonly trustProxy?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly socketPath?: string
}

export interface InteractiveDaemonHandles {
  readonly ptyWs: PtyWsServer
  readonly ptyBroker: PtyBroker
  readonly rpcMethods: ReadonlyArray<[string, RpcMethodSpec]>
  readonly uploads: DaemonUploadStore
  readonly attachments: ConversationAttachmentStore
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
  const canDeviceMutate = async (deviceId: number): Promise<boolean> => {
    const role = await options.auth.getDeviceRole(deviceId)
    return role === 'owner' || role === 'operator'
  }
  const uploads = new DaemonUploadStore({ dataDir: options.dataDir })
  const attachments =
    options.attachmentStore ?? new ConversationAttachmentStore({ dataDir: options.dataDir })
  const isAuthorizedConv = (conversationId: number): boolean => {
    const sessionPath = `durable://${conversationId}`
    return (
      options.sessionIndex.isAuthorizedDurableSession(sessionPath) &&
      !options.sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
    )
  }
  const isRemoteConv = (conversationId: number): boolean =>
    isRemoteWorkspaceKey(
      options.sessionIndex.getDurableWorkspacePath(`durable://${conversationId}`)
    )
  const ptyBroker =
    options.ptyBroker ??
    createDetachedPtyBroker({
      dataDir: options.dataDir,
      allowLocalFallback: Boolean(process.env.VITEST),
    })
  const ptyWs = new PtyWsServer({
    isControlEnabled: options.isControlEnabled,
    isDeviceActive,
    canDeviceMutate,
    broker: ptyBroker,
    authorizeCwd: (cwd) => resolveAuthorizedCwdOrNull(cwdDeps(), cwd),
    trustProxy: options.trustProxy,
    allowedOrigins: options.allowedOrigins,
    socketPath: options.socketPath,
  })
  const rpcMethods = buildPtyRpcMethods({
    getCwdDeps: cwdDeps,
    broker: ptyBroker,
  })

  const checkTicketDeviceAccess = async (
    deviceId: number
  ): Promise<{ status: number; body: unknown } | null> => {
    if (!options.isControlEnabled()) return { status: 403, body: { error: 'control_disabled' } }
    const role = await options.auth.getDeviceRole(deviceId).catch(() => null)
    if (!role) return { status: 401, body: { error: 'unauthorized' } }
    if (role === 'viewer') return { status: 403, body: { error: 'insufficient_role' } }
    return options.isControlEnabled() ? null : { status: 403, body: { error: 'control_disabled' } }
  }

  const ticketRoutes: RemoteTicketRouteOptions = {
    async mintPtyTicket(deviceId, rawBody) {
      if (!options.isControlEnabled()) return { status: 403, body: { error: 'control_disabled' } }
      const parsed = ptyTicketSchema.safeParse(rawBody)
      if (!parsed.success) return { status: 400, body: { error: 'invalid_request' } }
      try {
        const denied = await checkTicketDeviceAccess(deviceId)
        if (denied) return denied
        if ('ptyId' in parsed.data) {
          const reqPtyId = parsed.data.ptyId
          const found = (await ptyBroker.list()).find((item) => item.id === reqPtyId)
          if (!found) return { status: 404, body: { error: 'pty_not_found' } }
          const authz = await resolveAuthorizedCwd(cwdDeps(), found.cwd)
          const minted = ptyWs.mintTicket(deviceId, {
            mode: 'attach',
            ptyId: found.id,
            cwd: authz.cwd,
          })
          const wsPath = `/api/v1/pty/${encodeURIComponent(found.id)}/attach`
          return { status: 200, body: { ok: true, ...minted, ptyId: found.id, wsPath } }
        }
        const authz = await resolveAuthorizedCwd(cwdDeps(), parsed.data.cwd)
        const { cols, rows } = parsed.data
        const minted = ptyWs.mintTicket(deviceId, { mode: 'spawn', cwd: authz.cwd, cols, rows })
        return { status: 200, body: { ok: true, ...minted } }
      } catch (err) {
        return errorResponse(err)
      }
    },

    async mintUploadTicket(deviceId, rawBody) {
      if (!options.isControlEnabled()) return { status: 403, body: { error: 'control_disabled' } }
      const parsed = uploadTicketSchema.safeParse(rawBody)
      if (!parsed.success) return { status: 400, body: { error: 'invalid_request' } }
      try {
        const authz = await resolveAuthorizedCwd(cwdDeps(), parsed.data.cwd)
        const denied = await checkTicketDeviceAccess(deviceId)
        if (denied) return denied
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
        { uploads, isControlEnabled: options.isControlEnabled, isDeviceActive, canDeviceMutate },
        ticket,
        request,
        response
      )
    },

    async mintAttachmentTicket(deviceId, rawBody) {
      if (!options.isControlEnabled()) return { status: 403, body: { error: 'control_disabled' } }
      const parsed = attachmentTicketRequestSchema.safeParse(rawBody)
      if (!parsed.success) return { status: 400, body: { error: 'invalid_request' } }
      if (!isAuthorizedConv(parsed.data.conversationId)) {
        return { status: 404, body: { error: 'not_found' } }
      }
      if (isRemoteConv(parsed.data.conversationId)) {
        return { status: 400, body: { error: 'remote_attachments_unsupported' } }
      }
      const mimeType = parsed.data.mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
      if (isBlockedAttachmentFile(parsed.data.fileName, mimeType)) {
        return { status: 415, body: { error: 'unsupported_media_type' } }
      }
      const maxBytes = Math.min(parsed.data.size, ATTACHMENT_MAX_FILE_BYTES)
      const minted = attachments.mintTicket(deviceId, {
        conversationId: parsed.data.conversationId,
        fileName: parsed.data.fileName,
        mimeType,
        maxBytes,
      })
      return {
        status: 200,
        body: {
          ok: true,
          ticket: minted.ticket,
          uploadUrl: `/api/attachments/${minted.ticket}`,
          expiresAt: minted.expiresAt,
          ttlSeconds: minted.ttlSeconds,
          maxBytes,
        },
      }
    },

    handleAttachmentPut(ticket, request, response) {
      return handleAttachmentPutStream(
        {
          attachments,
          isControlEnabled: options.isControlEnabled,
          isDeviceActive,
          canDeviceMutate,
          isAuthorizedConversation: (id) => isAuthorizedConv(id) && !isRemoteConv(id),
        },
        ticket,
        request,
        response
      )
    },
  }

  return {
    ptyWs,
    ptyBroker,
    rpcMethods,
    uploads,
    attachments,
    ticketRoutes,
    handleUpgrade: (request, socket, head, state) =>
      ptyWs.handleUpgrade(request, socket, head, state),
    dropDevice: (deviceId) => {
      ptyWs.dropDevice(deviceId)
      uploads.dropDevice(deviceId)
      attachments.dropDevice(deviceId)
    },
    closeAll: () => {
      ptyWs.closeAll()
      void ptyBroker.disconnect().catch(() => undefined)
      uploads.clear()
      attachments.closeAll()
    },
  }
}
