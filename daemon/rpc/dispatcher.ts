import { sanitizeCfSubject } from '../cfAccessConfig'
import type { DeviceRole } from '../../server/remote/devices'
import {
  checkRpcAccess,
  type RemoteRpcDispatcher,
  type RemoteRpcMethodMeta,
  type RemoteRpcResult,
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
  readonly resolveDeviceRole?: (deviceId: number) => Promise<DeviceRole | null>
  readonly onAudit?: (line: string) => void
}): RemoteRpcDispatcher {
  const { methods, isControlEnabled, resolveDeviceRole, onAudit } = options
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
      let role: DeviceRole
      if (resolveDeviceRole) {
        const lookedUp = await resolveDeviceRole(context.deviceId)
        if (!lookedUp) return { status: 401, body: { error: 'unauthorized' } }
        role = lookedUp
      } else {
        if (!context.role) return { status: 401, body: { error: 'unauthorized' } }
        role = context.role
      }
      const denied = checkRpcAccess(spec.access, role, isControlEnabled())
      if (denied) return denied
      if (!dispatchOptions?.beforeBodyChecked) {
        const blocked = spec.beforeBody?.(context.deviceId) ?? null
        if (blocked) return blocked
      }
      const decoded = spec.schema.safeParse(rawBody === undefined ? {} : rawBody)
      if (!decoded.success) {
        return { status: 400, body: { error: 'invalid_request' } }
      }
      try {
        const result = await spec.handler(decoded.data, { ...context, role })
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
