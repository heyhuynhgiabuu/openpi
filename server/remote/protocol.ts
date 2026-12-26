/**
 * remote/protocol — Zod schemas and shared shapes for non-RPC HTTP endpoints.
 * RPC payloads are validated directly inside `daemon/rpc/*`.
 */

import { z } from 'zod'
import type { DeviceRole } from './devices'

/** Body of POST /api/pair. The name is what the device list shows. */
export const pairRequestSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
    name: z.string().trim().min(1).max(64),
  })
  .strict()
export type PairRequest = z.infer<typeof pairRequestSchema>

/** Body of POST /api/viewer/redeem. Single-use viewer invite token from `#viewer=` fragment. */
export const viewerRedeemRequestSchema = z
  .object({
    inviteToken: z.string().min(16).max(128),
  })
  .strict()
export type ViewerRedeemRequest = z.infer<typeof viewerRedeemRequestSchema>

/** Body of GET /api/capabilities and SSE `control_update` frames. */
export interface RemoteCapabilities {
  controlEnabled: boolean
  hasActiveSession: boolean
  browserAvailable?: boolean
  multiSession?: boolean
  deviceRole?: DeviceRole
  deviceExpiresAt?: string | null
}
