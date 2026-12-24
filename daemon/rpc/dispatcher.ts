import { sanitizeCfSubject } from '../cfAccessConfig'
import type {
  RemoteRpcDispatcher,
  RemoteRpcMethodMeta,
  RemoteRpcResult,
} from '../../server/remote/serverRpc'
import { formatRpcResult, RpcError, type RpcMethodSpec } from './types'

function mapRpcError(error: unknown): RemoteRpcResult | null {
  if (error instanceof RpcError) {
    return { status: error.status, body: { error: error.code, message: error.message } }
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number' &&
    'code' in error &&
    typeof error.code === 'string' &&
    (error.status === 400 ||
      error.status === 403 ||
      error.status === 404 ||
      error.status === 409 ||
      error.status === 410 ||
      error.status === 429)
  ) {
    return { status: error.status, body: { error: error.code } }
  }
  return null
}

export function createRpcDispatcher(options: {
  readonly methods: ReadonlyMap<string, RpcMethodSpec>
  readonly isControlEnabled: () => boolean
  readonly onAudit?: (line: string) => void
}): RemoteRpcDispatcher {
  const { methods, isControlEnabled, onAudit } = options
  return {
    isControlEnabled,
    getMethodMeta(method: string): RemoteRpcMethodMeta | null {
      const spec = methods.get(method)
      if (!spec) return null
      return {
        access: spec.access,
        maxBodyBytes: spec.maxBodyBytes,
        beforeBody: spec.beforeBody,
      }
    },
    async dispatch(method, rawBody, context, dispatchOptions) {
      const spec = methods.get(method)
      if (!spec) return { status: 501, body: { error: 'not_in_allowlist' } }
      if (spec.access === 'mutate' && !isControlEnabled()) {
        return { status: 403, body: { error: 'remote_control_disabled' } }
      }
      if (!dispatchOptions?.beforeBodyChecked) {
        const blocked = spec.beforeBody?.(context.deviceId) ?? null
        if (blocked) return blocked
      }
      const decoded = spec.schema.safeParse(rawBody === undefined ? {} : rawBody)
      if (!decoded.success) {
        return { status: 400, body: { error: 'invalid_request' } }
      }
      try {
        const result = await spec.handler(decoded.data, context)
        if (spec.access !== 'read') {
          const cfSub = sanitizeCfSubject(context.cfSubject)
          const subSuffix = cfSub ? ` cf_sub=${cfSub}` : ''
          onAudit?.(`[openpi:daemon:rpc] ${method} from device #${context.deviceId}${subSuffix}`)
        }
        return formatRpcResult(result)
      } catch (error) {
        const mapped = mapRpcError(error)
        if (mapped) return mapped
        throw error
      }
    },
  }
}
