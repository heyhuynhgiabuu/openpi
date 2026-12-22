import { z } from 'zod'
import type { RemoteAuth } from '../../electron/remote/auth'
import type { RemoteDeviceStore } from '../../electron/remote/devices'
import type { RemoteDevice } from '../../src/lib/ipc'
import { defineRpcMethod, DEFAULT_RPC_MAX_BODY_BYTES, RpcError, type RpcMethodSpec } from './types'

export interface DeviceRpcDeps {
  readonly auth: RemoteAuth
  readonly deviceStore: RemoteDeviceStore
  readonly localAttachDeviceId?: number
}

const emptyObjectSchema = z.object({}).strict()
const revokeDeviceSchema = z
  .object({
    deviceId: z.number().int().positive().safe(),
  })
  .strict()

function toPublicDevice(row: {
  id: number
  name: string
  createdAt: string
  lastSeenAt: string | null
  revokedAt: string | null
}): RemoteDevice {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
  }
}

export function buildDeviceRpcMethods(deps: DeviceRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  return [
    [
      'devices.list',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: emptyObjectSchema,
        handler: async (_input, context) => {
          const rows = await deps.deviceStore.list()
          return {
            devices: rows.map(toPublicDevice),
            currentDeviceId: context.deviceId,
            protectedDeviceId: deps.localAttachDeviceId ?? null,
          }
        },
      }),
    ],
    [
      'devices.revoke',
      defineRpcMethod({
        access: 'mutate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: revokeDeviceSchema,
        handler: async ({ deviceId }, context) => {
          if (deps.localAttachDeviceId !== undefined && deviceId === deps.localAttachDeviceId) {
            throw new RpcError(
              403,
              'cannot_revoke_local_desktop',
              'Cannot revoke the local desktop attach device over HTTP RPC.'
            )
          }
          if (deviceId === context.deviceId) {
            throw new RpcError(
              409,
              'cannot_revoke_current_device',
              'Cannot revoke the currently authenticated device.'
            )
          }
          const revoked = await deps.auth.revokeDevice(deviceId)
          if (!revoked) {
            throw new RpcError(404, 'device_not_found', 'Device not found or already revoked.')
          }
          return { ok: true, deviceId }
        },
      }),
    ],
  ]
}
