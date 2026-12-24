import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJsonBody, respond } from './serverHttp'

export type RpcAccessLevel = 'read' | 'gate' | 'mutate'

export interface RemoteRpcMethodMeta {
  readonly access: RpcAccessLevel
  readonly maxBodyBytes: number
  readonly beforeBody?: (deviceId: number) => RemoteRpcResult | null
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
    context: { readonly deviceId: number; readonly cfSubject?: string },
    options?: { readonly beforeBodyChecked?: boolean }
  ): Promise<RemoteRpcResult>
}

/**
 * Handles authenticated, Origin-checked `POST /api/rpc/:method` requests:
 * enforces static allowlist lookup, `controlEnabled`, and optional `beforeBody`
 * rate limits BEFORE buffering any body, then parses JSON using `maxBodyBytes`.
 */
export async function handleRpcHttpRequest(
  rpc: RemoteRpcDispatcher | undefined,
  method: string,
  deviceId: number,
  request: IncomingMessage,
  response: ServerResponse,
  cfSubject?: string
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
  const blocked = meta.beforeBody?.(deviceId) ?? null
  if (blocked) {
    respond(response, blocked.status, blocked.body, { closeConnection: true })
    return
  }
  const parsed = await readJsonBody(request, meta.maxBodyBytes)
  if (!parsed.ok) {
    respond(response, parsed.status, { error: parsed.error })
    return
  }
  const context = cfSubject !== undefined ? { deviceId, cfSubject } : { deviceId }
  const result = await rpc.dispatch(method, parsed.body, context, { beforeBodyChecked: true })
  respond(response, result.status, result.body)
}
