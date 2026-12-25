import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RemoteAuth } from './auth'
import { pairRequestSchema, viewerRedeemRequestSchema } from './protocol'
import { checkServerOrigin, type BoundServerState } from './serverBind'
import { readJsonBody, respond } from './serverHttp'

export interface PairRouteOptions {
  auth: RemoteAuth
  trustProxy?: boolean
  allowedOrigins?: readonly string[]
  socketPath?: string
}

function resolveClientIp(request: IncomingMessage, trustProxy?: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers['cf-connecting-ip']
    if (typeof forwarded === 'string') {
      const trimmed = forwarded.trim()
      if (trimmed.length > 0 && trimmed.length <= 64 && !/\s/.test(trimmed)) return trimmed
    }
  }
  return request.socket.remoteAddress ?? 'unknown'
}

export async function handlePairRequest(
  options: PairRouteOptions,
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
    if (result.reason === 'rate_limited') respond(response, 429, { error: 'rate_limited' })
    else respond(response, 403, { error: 'bad_code' })
    return
  }
  respond(response, 200, { deviceToken: result.deviceToken, deviceName: result.device.name })
}

export async function handleViewerRedeemRequest(
  options: PairRouteOptions,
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
  const decoded = viewerRedeemRequestSchema.safeParse(parsed.body)
  if (!decoded.success) {
    // Byte-identical 403 bad_code prevents probing invite format vs validity.
    respond(response, 403, { error: 'bad_code' })
    return
  }
  const ip = resolveClientIp(request, options.trustProxy)
  const result = await options.auth.redeemViewerInvite(decoded.data.inviteToken, ip)
  if (!result.ok) {
    if (result.reason === 'rate_limited') respond(response, 429, { error: 'rate_limited' })
    else respond(response, 403, { error: 'bad_code' })
    return
  }
  respond(response, 200, {
    deviceToken: result.deviceToken,
    deviceName: result.device.name,
    role: result.device.role,
    expiresAt: result.device.expiresAt,
  })
}

export async function handleAuthBootstrapRoute(
  handler: string,
  options: PairRouteOptions,
  state: BoundServerState,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  if (handler === 'pair') {
    await handlePairRequest(options, state, request, response)
    return true
  }
  if (handler === 'viewer-redeem') {
    await handleViewerRedeemRequest(options, state, request, response)
    return true
  }
  return false
}
