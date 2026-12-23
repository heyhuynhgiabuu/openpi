import type { IncomingMessage, ServerResponse } from 'node:http'
import { checkServerHost, checkServerOrigin, type BoundServerState } from './serverBind'
import { respond } from './serverHttp'

export interface RemoteTicketRouteOptions {
  readonly mintPtyTicket: (
    deviceId: number,
    body: unknown
  ) => Promise<{ status: number; body: unknown }>
  readonly mintUploadTicket: (
    deviceId: number,
    body: unknown
  ) => Promise<{ status: number; body: unknown }>
  readonly handleUploadPut: (
    ticket: string,
    request: IncomingMessage,
    response: ServerResponse
  ) => Promise<void>
  readonly mintAttachmentTicket?: (
    deviceId: number,
    body: unknown
  ) => Promise<{ status: number; body: unknown }>
  readonly handleAttachmentPut?: (
    ticket: string,
    request: IncomingMessage,
    response: ServerResponse
  ) => Promise<void>
}

function hasStrictSameOriginFetchSite(request: IncomingMessage): boolean {
  const raw = request.headers['sec-fetch-site']
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string' || header.trim() === '') return true
  return header.trim().toLowerCase() === 'same-origin'
}

export async function dispatchUploadPutRoute(
  options: {
    ticketRoutes?: RemoteTicketRouteOptions
    trustProxy?: boolean
    allowedOrigins?: readonly string[]
    socketPath?: string
  },
  state: BoundServerState,
  ticket: string,
  request: IncomingMessage,
  response: ServerResponse,
  kind: 'upload' | 'attachment' = 'upload'
): Promise<void> {
  if (!options.ticketRoutes) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  const handler =
    kind === 'attachment'
      ? options.ticketRoutes.handleAttachmentPut
      : options.ticketRoutes.handleUploadPut
  if (!handler) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  if (checkServerHost(options, request, state) !== null) {
    respond(response, 403, { error: 'forbidden_host' }, { closeConnection: true })
    return
  }
  const originError = checkServerOrigin(options, request, state)
  if (originError) {
    respond(response, 403, { error: originError }, { closeConnection: true })
    return
  }
  if (!hasStrictSameOriginFetchSite(request)) {
    respond(response, 403, { error: 'forbidden_origin' }, { closeConnection: true })
    return
  }
  await handler(ticket, request, response)
}
