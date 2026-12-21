import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RemoteAuth } from './auth'
import { pairRequestSchema } from './protocol'
import { checkServerOrigin, type BoundServerState } from './serverBind'
import { readJsonBody, respond } from './serverHttp'

export async function handlePairRequest(
  options: {
    auth: RemoteAuth
    trustProxy?: boolean
    allowedOrigins?: readonly string[]
    socketPath?: string
  },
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
  respond(response, 200, { deviceToken: result.deviceToken, deviceName: result.device.name })
}
