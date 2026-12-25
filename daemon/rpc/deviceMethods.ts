import { z } from 'zod'
import type { RemoteAuth } from '../../server/remote/auth'
import {
  deviceRoleSchema,
  type DeviceRole,
  type RemoteDeviceStore,
} from '../../server/remote/devices'
import {
  MAX_VIEWER_DEVICE_TTL_MINUTES,
  MIN_VIEWER_DEVICE_TTL_MINUTES,
} from '../../server/remote/viewerInvites'
import type { RemoteDevice } from '../../src/lib/ipc'
import type { SseHub } from '../../server/remote/sse'
import { defineRpcMethod, DEFAULT_RPC_MAX_BODY_BYTES, RpcError, type RpcMethodSpec } from './types'

export interface DeviceRpcDeps {
  readonly auth: RemoteAuth
  readonly deviceStore: RemoteDeviceStore
  readonly localAttachDeviceId?: number
  readonly hub?: Pick<SseHub, 'sendToDevice'>
  readonly isControlEnabled?: () => boolean
  readonly onDeviceRoleChanged?: (deviceId: number, role: DeviceRole) => void
}

const emptyObjectSchema = z.object({}).strict()
const revokeDeviceSchema = z
  .object({
    deviceId: z.number().int().positive().safe(),
  })
  .strict()

const setDeviceRoleSchema = z
  .object({
    deviceId: z.number().int().positive().safe(),
    role: deviceRoleSchema,
  })
  .strict()

const createViewerInviteSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    deviceTtlMinutes: z
      .number()
      .int()
      .min(MIN_VIEWER_DEVICE_TTL_MINUTES)
      .max(MAX_VIEWER_DEVICE_TTL_MINUTES)
      .optional(),
  })
  .strict()

function toPublicDevice(row: {
  id: number
  name: string
  role: DeviceRole
  createdAt: string
  lastSeenAt: string | null
  revokedAt: string | null
  expiresAt?: string | null
}): RemoteDevice {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
    expiresAt: row.expiresAt ?? null,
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
          if (context.role !== 'owner') {
            throw new RpcError(
              403,
              'insufficient_role',
              'Only owner devices can list paired devices.'
            )
          }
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
        access: 'admin',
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
          const result = await deps.auth.revokeDeviceGuarded(deviceId)
          if (result === 'not_found') {
            throw new RpcError(404, 'device_not_found', 'Device not found or already revoked.')
          }
          if (result === 'last_owner') {
            throw new RpcError(
              409,
              'cannot_revoke_last_owner',
              'Cannot revoke the last active owner device.'
            )
          }
          return { ok: true, deviceId }
        },
      }),
    ],
    [
      'devices.setRole',
      defineRpcMethod({
        access: 'admin',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: setDeviceRoleSchema,
        handler: async ({ deviceId, role }, context) => {
          if (deps.localAttachDeviceId !== undefined && deviceId === deps.localAttachDeviceId) {
            throw new RpcError(
              403,
              'cannot_modify_local_desktop',
              'Cannot modify the role of the local desktop attach device over HTTP RPC.'
            )
          }
          if (deviceId === context.deviceId && role !== 'owner') {
            throw new RpcError(
              409,
              'cannot_demote_current_device',
              'Cannot demote the currently authenticated device.'
            )
          }
          const result = await deps.auth.setDeviceRole(deviceId, role)
          if (result === 'not_found') {
            throw new RpcError(404, 'device_not_found', 'Device not found or already revoked.')
          }
          if (result === 'expiring_device') {
            throw new RpcError(
              409,
              'cannot_modify_expiring_device',
              'Cannot change role of a time-limited viewer device.'
            )
          }
          if (result === 'last_owner') {
            throw new RpcError(
              409,
              'cannot_demote_last_owner',
              'Cannot demote the last active owner device.'
            )
          }
          deps.onDeviceRoleChanged?.(deviceId, role)
          deps.hub?.sendToDevice(deviceId, 'control_update', {
            controlEnabled: deps.isControlEnabled?.() ?? true,
            hasActiveSession: false,
            deviceRole: role,
          })
          return { ok: true, deviceId, role }
        },
      }),
    ],
    [
      'devices.createViewerInvite',
      defineRpcMethod({
        access: 'admin',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: createViewerInviteSchema,
        handler: (input) => deps.auth.createViewerInvite(input),
      }),
    ],
  ]
}
