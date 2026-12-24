import { z } from 'zod'
import type { DeviceRole } from '../../server/remote/devices'
import type { RemoteRpcMethodMeta, RemoteRpcResult } from '../../server/remote/serverRpc'

export const DEFAULT_RPC_MAX_BODY_BYTES = 64 * 1024
export const PROMPT_RPC_MAX_BODY_BYTES = 4 * 1024 * 1024

export class RpcError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.name = 'RpcError'
    this.status = status
    this.code = code
  }
}

export interface RpcCallContext {
  readonly deviceId: number
  readonly role?: DeviceRole
  readonly cfSubject?: string
}

export interface RpcMethodSpec<
  TSchema extends z.ZodTypeAny = z.ZodTypeAny,
> extends RemoteRpcMethodMeta {
  readonly schema: TSchema
  readonly handler: (input: z.infer<TSchema>, context: RpcCallContext) => Promise<unknown> | unknown
}

export function defineRpcMethod<TSchema extends z.ZodTypeAny>(
  spec: RpcMethodSpec<TSchema>
): RpcMethodSpec<z.ZodTypeAny> {
  // SAFETY: `createRpcDispatcher` parses `rawBody` with `spec.schema` before invoking `spec.handler`.
  return spec as unknown as RpcMethodSpec<z.ZodTypeAny>
}

export function formatRpcResult(value: unknown): RemoteRpcResult {
  if (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    typeof value.status === 'number' &&
    'body' in value &&
    Object.keys(value).length === 2
  ) {
    return { status: value.status, body: value.body }
  }
  return { status: 200, body: { ok: true, data: value ?? null } }
}
