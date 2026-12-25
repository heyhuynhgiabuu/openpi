/**
 * remote/handlers — non-RPC control-plane HTTP handlers (`health`, `capabilities`).
 * All interactive mutations, reads, and gate resolutions run through `/api/rpc/:method`.
 */

import type { RemoteCapabilities } from './protocol'
import type { RemoteHandlers } from './server'

export interface RemoteHandlersDeps {
  getHealth?: () => object | Promise<object>
  isControlEnabled?: () => boolean
  isBrowserAvailable?: () => boolean
  multiSession?: boolean
}

/** Handler results may carry an explicit status; plain values are 200. */
export type RemoteHandlerResult = { status: number; body: unknown } | object

export function createRemoteHandlers(deps: RemoteHandlersDeps): RemoteHandlers {
  const handlers: RemoteHandlers = {
    capabilities: async (context) => {
      const caps: RemoteCapabilities = {
        controlEnabled: Boolean(deps.isControlEnabled?.()),
        hasActiveSession: false,
      }
      if (deps.isBrowserAvailable) caps.browserAvailable = deps.isBrowserAvailable()
      if (deps.multiSession === true) caps.multiSession = true
      if (context.role) caps.deviceRole = context.role
      if (context.expiresAt !== undefined) caps.deviceExpiresAt = context.expiresAt
      return caps
    },
  }
  if (deps.getHealth) {
    const getHealth = deps.getHealth
    handlers.health = async () => getHealth()
  }
  return handlers
}
