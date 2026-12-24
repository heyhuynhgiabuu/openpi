/**
 * remote/server — P0 HTTP server.
 * Security order: 1. allowlist (501) -> 2. bearer auth (401) -> 3. Origin on POST (403)
 * -> 4. JSON body cap -> 5. dispatch. No CORS, no-store JSON responses.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { Duplex } from 'node:stream'
import {
  enforceCfAccessHttp,
  enforceCfAccessUpgrade,
  type CfAccessVerifier,
} from '../../daemon/cfAccess'
import { matchRemoteRoute, type RemoteHandlerId } from './allowlist'
import type { RemoteAuth } from './auth'
import {
  type BoundServerState,
  checkServerHost,
  checkServerOrigin,
  DEFAULT_REMOTE_HOST,
  DEFAULT_REMOTE_PORT,
  listenRemoteServer,
  parseConversationIdParam,
  resolveRemoteBind,
  SSE_HEADERS,
} from './serverBind'
import type { SseHub } from './sse'
import { dispatchStaticRoute } from './serverShell'
import {
  isStatusResult,
  readJsonBody,
  respond,
  writeUpgradeRejection,
  type BodyParse,
} from './serverHttp'
import { dispatchFileRoute, isFileRouteHandler, type RemoteFileRouteOptions } from './serverFiles'
import { handlePairRequest } from './serverPair'
import { handleRpcHttpRequest, type RemoteRpcDispatcher } from './serverRpc'
import { dispatchUploadPutRoute, type RemoteTicketRouteOptions } from './serverTickets'

export { DEFAULT_REMOTE_HOST, DEFAULT_REMOTE_PORT, resolveRemoteBind }
export type { BodyParse, RemoteRpcDispatcher }

/** Read-model/stream handlers, supplied by later slices; absent = 501 for now. */
export type RemoteHandlers = Partial<Record<Exclude<RemoteHandlerId, 'pair'>, RemoteHandler>>

export interface RemoteHandler {
  (context: RemoteRequestContext): Promise<unknown>
}

export interface RemoteRequestContext {
  /** Decoded path parameter, keyed as declared in the allowlist pattern. */
  params: Record<string, string>
  /** Parsed JSON body (POST only; validated further by the handler). */
  body: unknown
  /** The authenticated device, when the route is bearer-guarded. */
  deviceId: number
}

export interface RemoteServerOptions {
  auth: RemoteAuth
  handlers: RemoteHandlers
  port: number
  host?: string
  socketPath?: string
  allowedOrigins?: readonly string[]
  trustProxy?: boolean
  authorizeConversationEvents?: (conversationId: number) => boolean | Promise<boolean>
  hub?: SseHub
  serveWebUi?: (
    request: IncomingMessage,
    pathname: string,
    response: ServerResponse
  ) => boolean | Promise<boolean>
  rpc?: RemoteRpcDispatcher
  fileRoutes?: Omit<RemoteFileRouteOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'>
  ticketRoutes?: RemoteTicketRouteOptions
  cfAccess?: CfAccessVerifier
  upgrade?: (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    state: BoundServerState
  ) => void
}

export interface RunningRemoteServer {
  port: number
  socketPath?: string
  stop: () => Promise<void>
}

export function startRemoteServer(options: RemoteServerOptions): Promise<RunningRemoteServer> {
  const state: BoundServerState = { expectedHosts: null }
  const server = createServer((request, response) => {
    void handleRequest(options, state, request, response)
  })
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => undefined)
    const runUpgrade = async (): Promise<void> => {
      if (!(await enforceCfAccessUpgrade(options.cfAccess, request, socket))) return
      if (!options.upgrade) {
        writeUpgradeRejection(socket, 404, 'Not Found')
        return
      }
      options.upgrade(request, socket, head, state)
    }
    void runUpgrade().catch(() => {
      writeUpgradeRejection(socket, 500, 'Internal Server Error')
    })
  })
  return listenRemoteServer(server, options, state)
}

// ── request pipeline ─────────────────────────────────────────────────────────

async function handleRequest(
  options: RemoteServerOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  let routeLabel = '<unmatched>'
  try {
    // Enforce Cloudflare Access before allowlist matching so unauthenticated probes see uniform 403.
    const cfAccessCheck = await enforceCfAccessHttp(options.cfAccess, request, response)
    if (!cfAccessCheck) return
    const cfSubject = cfAccessCheck.subject
    const pathname = (request.url ?? '/').split('?')[0]
    const match = matchRemoteRoute(request.method ?? 'GET', pathname)
    if (!match) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    routeLabel = match.route.pattern

    // Public fixed-name static shell: no Origin, auth, or body.
    if (await dispatchStaticRoute(match.route.handler, options, request, pathname, response)) {
      return
    }

    if (match.route.handler === 'pair') {
      await handlePairRequest(options, state, request, response)
      return
    }
    if (isFileRouteHandler(match.route.handler)) {
      await dispatchFileRoute(match.route.handler, options, state, request, response, undefined, {
        token: match.params.token,
        id: match.params.id,
        conversationId: match.params.conversationId,
      })
      return
    }
    if (match.route.handler === 'upload-put' || match.route.handler === 'attachment-put') {
      const kind = match.route.handler === 'attachment-put' ? 'attachment' : 'upload'
      await dispatchUploadPutRoute(
        options,
        state,
        match.params.ticket ?? '',
        request,
        response,
        kind
      )
      return
    }

    const device = await authenticate(options, request)
    if (!device) {
      console.warn(
        `[openpi:remote] 401 ${request.method} ${routeLabel} from ${request.socket.remoteAddress ?? 'unknown'}`
      )
      respond(response, 401, { error: 'unauthorized' }, { closeConnection: true })
      return
    }

    if (match.route.method === 'POST') {
      const originError = checkServerOrigin(options, request, state)
      if (originError) {
        respond(response, 403, { error: originError }, { closeConnection: true })
        return
      }
    } else if (checkServerHost(options, request, state) !== null) {
      respond(response, 403, { error: 'forbidden_host' }, { closeConnection: true })
      return
    }

    if (match.route.handler === 'file-session') {
      await dispatchFileRoute('file-session', options, state, request, response, device.id)
      return
    }

    if (match.route.handler === 'rpc') {
      await handleRpcHttpRequest(
        options.rpc,
        match.params.method ?? '',
        device.id,
        request,
        response,
        cfSubject
      )
      return
    }

    let body: unknown = undefined
    if (match.route.method === 'POST') {
      const parsed = await readJsonBody(request)
      if (!parsed.ok) {
        respond(response, parsed.status, { error: parsed.error })
        return
      }
      body = parsed.body
    }

    if (match.route.handler === 'events') {
      if (!options.hub) {
        respond(response, 501, { error: 'not_in_allowlist' })
        return
      }
      response.writeHead(200, SSE_HEADERS)
      options.hub.attach(response, device.id)
      return
    }

    if (match.route.handler === 'conversation-events') {
      const convId = parseConversationIdParam(match.params.id ?? '')
      if (convId === null) {
        respond(response, 400, { error: 'invalid_conversation_id' })
        return
      }
      if (!options.hub || !options.authorizeConversationEvents) {
        respond(response, 501, { error: 'not_in_allowlist' })
        return
      }
      if (!(await options.authorizeConversationEvents(convId))) {
        respond(response, 404, { error: 'not_found' })
        return
      }
      if (response.destroyed || response.writableEnded) return
      response.writeHead(200, SSE_HEADERS)
      options.hub.attachConversation(response, device.id, convId)
      return
    }

    if (
      match.route.handler === 'pty-ticket' ||
      match.route.handler === 'upload-ticket' ||
      match.route.handler === 'attachment-ticket'
    ) {
      if (!options.ticketRoutes) {
        respond(response, 501, { error: 'not_in_allowlist' })
        return
      }
      const res =
        match.route.handler === 'pty-ticket'
          ? await options.ticketRoutes.mintPtyTicket(device.id, body)
          : match.route.handler === 'attachment-ticket'
            ? options.ticketRoutes.mintAttachmentTicket
              ? await options.ticketRoutes.mintAttachmentTicket(device.id, body)
              : { status: 501, body: { error: 'not_in_allowlist' } }
            : await options.ticketRoutes.mintUploadTicket(device.id, body)
      respond(response, res.status, res.body)
      return
    }

    const handler = options.handlers[match.route.handler]
    if (!handler) {
      // Allowlisted but not wired yet (read models arrive in a later slice).
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }

    const result = await handler({ params: match.params, body, deviceId: device.id })
    if (isStatusResult(result)) {
      respond(response, result.status, result.body)
      return
    }
    respond(response, 200, result ?? { ok: true })
  } catch {
    // Any unhandled failure answers a bare 500; no internals or ticket paths leak.
    console.warn(
      `[openpi:remote] 500 ${request.method} ${routeLabel} from ${request.socket.remoteAddress ?? 'unknown'}`
    )
    respond(response, 500, { error: 'internal' })
  }
}

// ── auth and origin ──────────────────────────────────────────────────────────

async function authenticate(
  options: RemoteServerOptions,
  request: IncomingMessage
): Promise<{ id: number } | null> {
  const header = request.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length)
  if (token.length === 0 || token.length > 512) return null
  const device = await options.auth.verify(token)
  return device ? { id: device.id } : null
}
