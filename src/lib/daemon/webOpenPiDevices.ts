import { z } from 'zod'
import {
  remoteDeviceSchema,
  viewerInviteResultSchema,
  type RemoteDeviceRole,
  type RemoteStatus,
  type ViewerInviteResult,
} from '../ipc'
import { runtimeCapabilities } from './runtimeCapabilities'
import type { WebTabState } from './webOpenPiState'

const devicesListResponseSchema = z.object({
  devices: z.array(remoteDeviceSchema),
  currentDeviceId: z.number().int().positive(),
  protectedDeviceId: z.number().int().positive().nullable(),
})

export function createWebDeviceMethods(state: WebTabState) {
  return {
    remoteStatus: async (): Promise<RemoteStatus> => {
      const res = await state.client.rpc('devices.list', {}, devicesListResponseSchema)
      return {
        enabled: true,
        port: null,
        controlEnabled: runtimeCapabilities().controlEnabled,
        devices: res.devices,
        currentDeviceId: res.currentDeviceId,
        protectedDeviceId: res.protectedDeviceId,
      }
    },
    remoteRevokeDevice: async (id: number): Promise<void> => {
      await state.client.rpc('devices.revoke', { deviceId: id })
    },
    remoteSetDeviceRole: async (id: number, role: RemoteDeviceRole): Promise<void> => {
      await state.client.rpc('devices.setRole', { deviceId: id, role })
    },
    remoteCreateViewerInvite: async (input?: {
      name?: string
      deviceTtlMinutes?: number
    }): Promise<ViewerInviteResult> =>
      state.client.rpc('devices.createViewerInvite', input ?? {}, viewerInviteResultSchema),
  }
}
