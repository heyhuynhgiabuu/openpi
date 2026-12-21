/**
 * remote/server — the P0 HTTP server.
 *
 * Request order is the security contract:
 *   1. allowlist match — anything unmatched answers 501 without side effects
 *   2. bearer auth (except public static shell and /api/pair) — 401 with connection: close before body read
 *   3. Origin check on POST (CSRF; GETs are auth-guarded instead) — 403 with connection: close before body read
 *   4. body size cap and JSON parse
 *   5. handler dispatch; a route whose handler is not wired yet answers 501
 *
 * Responses are always JSON, carry no CORS headers, and are marked no-store.
 * The server exists only while the user has Remote enabled in Settings.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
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
import { serveShellFile, type ShellRoute } from './shell'
import { pairRequestSchema } from './protocol'
import { readJsonBody, respond, type BodyParse } from './serverHttp'
import { dispatchFileRoute, type RemoteFileRouteOptions } from './serverFiles'
import { handleRpcHttpRequest, type RemoteRpcDispatcher } from './serverRpc'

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
  shellDir?: string
  serveWebUi?: (pathname: string, response: ServerResponse) => boolean
  rpc?: RemoteRpcDispatcher
  fileRoutes?: Omit<RemoteFileRouteOptions, 'trustProxy' | 'allowedOrigins' | 'socketPath'>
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
  return listenRemoteServer(server, options, state)
}

// ── request pipeline ─────────────────────────────────────────────────────────

async function handleRequest(
  options: RemoteServerOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  try {
    const pathname = (request.url ?? '/').split('?')[0]
    const match = matchRemoteRoute(request.method ?? 'GET', pathname)
    if (!match) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }

    // Public fixed-name static shell: no Origin, auth, or body.
    if (match.route.handler === 'shell') {
      if (options.serveWebUi) {
        if (!options.serveWebUi(pathname, response)) {
          respond(response, 404, { error: 'shell_not_built' })
        }
        return
      }
      if (!options.shellDir) {
        respond(response, 404, { error: 'shell_not_built' })
        return
      }
      serveShellFile(options.shellDir, pathname as ShellRoute, response)
      return
    }

    if (match.route.handler === 'web-asset') {
      if (!options.serveWebUi || !options.serveWebUi(pathname, response)) {
        respond(response, 404, { error: 'not_found' })
      }
      return
    }

    if (match.route.handler === 'pair') {
      await handlePair(options, state, request, response)
      return
    }
    if (match.route.handler === 'file-logout' || match.route.handler === 'files') {
      await dispatchFileRoute(match.route.handler, options, state, request, response)
      return
    }

    const device = await authenticate(options, request)
    if (!device) {
      console.warn(
        `[openpi:remote] 401 ${request.method} ${pathname} from ${request.socket.remoteAddress ?? 'unknown'}`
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
        response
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
    // Any unhandled failure answers a bare 500; no internals leak.
    console.warn(
      `[openpi:remote] 500 ${request.method} ${(request.url ?? '/').split('?')[0]} from ${request.socket.remoteAddress ?? 'unknown'}`
    )
    respond(response, 500, { error: 'internal' })
  }
}

// ── pair endpoint (built-in; the only bearer-free route) ─────────────────────

async function handlePair(
  options: RemoteServerOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  if (request.method !== 'POST') {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  const originError = checkServerOrigin(options, request, state)
  if (originError) {
    respond(response, 403, { error: originError }, { closeConnection: true })
    return
  }
  const parsed = await readJsonBody(request)
  if (!parsed.ok) {
    respond(response, parsed.status, { error: parsed.error })
    return
  }
  const decoded = pairRequestSchema.safeParse(parsed.body)
  if (!decoded.success) {
    respond(response, 400, { error: 'invalid_request' })
    return
  }
  const ip = request.socket.remoteAddress ?? 'unknown'
  const result = await options.auth.pair(decoded.data.code, decoded.data.name, ip)
  if (!result.ok) {
    // bad_code answers byte-identically whatever the truth was; rate limits
    // get their own status so clients can back off.
    if (result.reason === 'rate_limited') {
      respond(response, 429, { error: 'rate_limited' })
    } else {
      respond(response, 403, { error: 'bad_code' })
    }
    return
  }
  // The device token is the one secret the response ever carries; never echo
  // the stored hash.
  respond(response, 200, { deviceToken: result.deviceToken, deviceName: result.device.name })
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

// ── responses ────────────────────────────────────────────────────────────────

function isStatusResult(value: unknown): value is { status: number; body: unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    typeof (value as { status: unknown }).status === 'number' &&
    'body' in value
  )
}
