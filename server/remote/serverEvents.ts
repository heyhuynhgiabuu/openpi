import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DeviceRole } from './devices'
import { parseConversationIdParam, SSE_HEADERS } from './serverBind'
import { respond } from './serverHttp'
import type { RemoteTicketRouteOptions } from './serverTickets'
import type { SseHub } from './sse'

function parseSingleQueryParam(request: IncomingMessage, key: string): string | null {
  try {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const values = url.searchParams.getAll(key)
    if (values.length > 1) return '__duplicate__'
    return values[0] ?? null
  } catch {
    return null
  }
}

export async function handleEventsRoute(params: {
  handler: 'events' | 'events-v1' | 'conversation-events'
  convIdParam?: string
  deviceId: number
  isDeviceActive?: (deviceId: number) => Promise<boolean>
  hub: SseHub | undefined
  authorizeConversationEvents: ((conversationId: number) => boolean | Promise<boolean>) | undefined
  request: IncomingMessage
  response: ServerResponse
}): Promise<void> {
  const { handler, deviceId, isDeviceActive, hub, authorizeConversationEvents, request, response } =
    params
  if (!hub) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  if (handler === 'events') {
    response.writeHead(200, SSE_HEADERS)
    hub.attach(response, deviceId)
    return
  }
  if (handler === 'conversation-events') {
    const convId = parseConversationIdParam(params.convIdParam ?? '')
    if (convId === null) {
      respond(response, 400, { error: 'invalid_conversation_id' })
      return
    }
    if (!authorizeConversationEvents) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    if (!(await authorizeConversationEvents(convId))) {
      respond(response, 404, { error: 'not_found' })
      return
    }
    if (isDeviceActive && !(await isDeviceActive(deviceId).catch(() => false))) {
      respond(response, 401, { error: 'unauthorized' }, { closeConnection: true })
      return
    }
    if (response.destroyed || response.writableEnded) return
    response.writeHead(200, SSE_HEADERS)
    hub.attachConversation(response, deviceId, convId)
    return
  }
  const rawConv = parseSingleQueryParam(request, 'conv')
  if (rawConv === '__duplicate__') {
    respond(response, 400, { error: 'invalid_conversation_id' })
    return
  }
  let convId: number | null = null
  if (rawConv !== null && rawConv.trim() !== '') {
    convId = parseConversationIdParam(rawConv.trim())
    if (convId === null) {
      respond(response, 400, { error: 'invalid_conversation_id' })
      return
    }
    if (!authorizeConversationEvents) {
      respond(response, 501, { error: 'not_in_allowlist' })
      return
    }
    if (!(await authorizeConversationEvents(convId))) {
      respond(response, 404, { error: 'not_found' })
      return
    }
    if (isDeviceActive && !(await isDeviceActive(deviceId).catch(() => false))) {
      respond(response, 401, { error: 'unauthorized' }, { closeConnection: true })
      return
    }
    if (response.destroyed || response.writableEnded) return
  }
  const queryCursor = parseSingleQueryParam(request, 'cursor')
  const rawHeaderCursor = request.headers['last-event-id']
  const headerCursor = Array.isArray(rawHeaderCursor) ? rawHeaderCursor[0] : rawHeaderCursor
  const cursor =
    queryCursor !== null && queryCursor !== '__duplicate__' && queryCursor.trim() !== ''
      ? queryCursor.trim()
      : typeof headerCursor === 'string' && headerCursor.trim() !== ''
        ? headerCursor.trim()
        : null
  response.writeHead(200, SSE_HEADERS)
  hub.attachMultiplexed(response, deviceId, { conversationId: convId, cursor })
}

export async function handleTicketMintRoute(params: {
  handler: 'pty-ticket' | 'upload-ticket' | 'attachment-ticket'
  deviceId: number
  deviceRole: DeviceRole
  body: unknown
  ticketRoutes: RemoteTicketRouteOptions | undefined
  response: ServerResponse
}): Promise<void> {
  const { handler, deviceId, deviceRole, body, ticketRoutes, response } = params
  if (deviceRole === 'viewer') {
    respond(response, 403, { error: 'insufficient_role' }, { closeConnection: true })
    return
  }
  if (!ticketRoutes) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  const res =
    handler === 'pty-ticket'
      ? await ticketRoutes.mintPtyTicket(deviceId, body)
      : handler === 'attachment-ticket'
        ? ticketRoutes.mintAttachmentTicket
          ? await ticketRoutes.mintAttachmentTicket(deviceId, body)
          : { status: 501, body: { error: 'not_in_allowlist' } }
        : await ticketRoutes.mintUploadTicket(deviceId, body)
  respond(response, res.status, res.body)
}
