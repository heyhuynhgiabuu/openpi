import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJsonBody, respond } from './serverHttp'

export type RpcAccessLevel = 'read' | 'gate' | 'mutate'

export interface RemoteRpcMethodMeta {
  readonly access: RpcAccessLevel
  readonly maxBodyBytes: number
}

export interface RemoteRpcResult {
  readonly status: number
  readonly body: unknown
}

export interface RemoteRpcDispatcher {
  isControlEnabled(): boolean
  getMethodMeta(method: string): RemoteRpcMethodMeta | null
  dispatch(
    method: string,
    rawBody: unknown,
    context: { readonly deviceId: number }
  ): Promise<RemoteRpcResult>
}

/**
 * Handles authenticated, Origin-checked `POST /api/rpc/:method` requests:
 * enforces static allowlist lookup and `controlEnabled` BEFORE buffering any body,
 * then parses JSON using the method's own `maxBodyBytes`.
 */
export async function handleRpcHttpRequest(
  rpc: RemoteRpcDispatcher | undefined,
  method: string,
  deviceId: number,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const meta = rpc?.getMethodMeta(method) ?? null
  if (!rpc || !meta) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  if (meta.access === 'mutate' && !rpc.isControlEnabled()) {
    respond(response, 403, { error: 'remote_control_disabled' }, { closeConnection: true })
    return
  }
  const parsed = await readJsonBody(request, meta.maxBodyBytes)
  if (!parsed.ok) {
    respond(response, parsed.status, { error: parsed.error })
    return
  }
  const result = await rpc.dispatch(method, parsed.body, { deviceId })
  respond(response, result.status, result.body)
}
