/**
 * remote/protocol — Zod schemas and shared shapes for non-RPC HTTP endpoints.
 * RPC payloads are validated directly inside `daemon/rpc/*`.
 */

import { z } from 'zod'

/** Body of POST /api/pair. The name is what the device list shows. */
export const pairRequestSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
    name: z.string().trim().min(1).max(64),
  })
  .strict()
export type PairRequest = z.infer<typeof pairRequestSchema>

/** Body of GET /api/capabilities and SSE `control_update` frames. */
export interface RemoteCapabilities {
  controlEnabled: boolean
  hasActiveSession: boolean
  browserAvailable?: boolean
  multiSession?: boolean
}
