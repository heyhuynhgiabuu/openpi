import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DeviceRole } from './devices'
import { readJsonBody, respond } from './serverHttp'

export type RpcAccessLevel = 'read' | 'gate' | 'mutate' | 'admin'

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
    context: {
      readonly deviceId: number
      readonly role?: DeviceRole
      readonly cfSubject?: string
    },
    options?: { readonly beforeBodyChecked?: boolean }
  ): Promise<RemoteRpcResult>
}

export function checkRpcAccess(
  access: RpcAccessLevel,
  role: DeviceRole,
  controlEnabled: boolean
): RemoteRpcResult | null {
  if (access === 'read') return null
  if (access === 'gate') {
    return role === 'viewer' ? { status: 403, body: { error: 'insufficient_role' } } : null
  }
  if (access === 'mutate') {
    if (role === 'viewer') return { status: 403, body: { error: 'insufficient_role' } }
    return controlEnabled ? null : { status: 403, body: { error: 'remote_control_disabled' } }
  }
  if (role !== 'owner') return { status: 403, body: { error: 'insufficient_role' } }
  return controlEnabled ? null : { status: 403, body: { error: 'remote_control_disabled' } }
}

/**
 * Handles authenticated, Origin-checked `POST /api/rpc/:method` requests:
 * enforces static allowlist lookup, role/controlEnabled access, and optional
 * `beforeBody` rate limits BEFORE buffering any body, then parses JSON using `maxBodyBytes`.
 */
export async function handleRpcHttpRequest(
  rpc: RemoteRpcDispatcher | undefined,
  method: string,
  deviceId: number,
  deviceRole: DeviceRole,
  request: IncomingMessage,
  response: ServerResponse,
  cfSubject?: string
): Promise<void> {
  const meta = rpc?.getMethodMeta(method) ?? null
  if (!rpc || !meta) {
    respond(response, 501, { error: 'not_in_allowlist' })
    return
  }
  const denied = checkRpcAccess(meta.access, deviceRole, rpc.isControlEnabled())
  if (denied) {
    respond(response, denied.status, denied.body, { closeConnection: true })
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
  const context =
    cfSubject !== undefined
      ? { deviceId, role: deviceRole, cfSubject }
      : { deviceId, role: deviceRole }
  const result = await rpc.dispatch(method, parsed.body, context, { beforeBodyChecked: true })
  respond(response, result.status, result.body)
}
