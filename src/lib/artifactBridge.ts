import { z } from 'zod'
import { validateArtifactStateJson } from './ipc/sandboxedArtifacts'

export const ARTIFACT_INIT_MESSAGE = 'coca:artifact:init'
export const ARTIFACT_STATE_MESSAGE = 'coca:artifact:state'

const incomingGetStateSchema = z
  .object({
    type: z.literal('coca:artifact:getState'),
    nonce: z.string().min(16).max(128),
  })
  .strict()

const incomingSetStateSchema = z
  .object({
    type: z.literal('coca:artifact:setState'),
    nonce: z.string().min(16).max(128),
    state: z.unknown(),
  })
  .strict()

const incomingArtifactMessageSchema = z.discriminatedUnion('type', [
  incomingGetStateSchema,
  incomingSetStateSchema,
])

export type ValidatedArtifactBridgeEvent =
  | { readonly kind: 'getState' }
  | { readonly kind: 'setState'; readonly state: unknown }

export function createArtifactBridgeNonce(): string {
  const bytes = new Uint8Array(18)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/**
 * Validates `window` `message` events from an opaque-origin `<iframe sandbox="allow-scripts">`.
 * Requires BOTH `event.source === iframeWindow` AND `event.origin === 'null'` plus exact
 * per-mount nonce match, strict Zod schema, <= 64 KiB JSON, depth <= 16, and no prototype keys.
 */
export function parseArtifactBridgeMessage(
  event: {
    readonly source: MessageEventSource | null
    readonly origin: string
    readonly data: unknown
  },
  expectedWindow: Window | null,
  expectedNonce: string
): ValidatedArtifactBridgeEvent | null {
  if (!expectedWindow || event.source !== expectedWindow) return null
  if (event.origin !== 'null') return null
  const parsed = incomingArtifactMessageSchema.safeParse(event.data)
  if (!parsed.success) return null
  if (parsed.data.nonce !== expectedNonce) return null
  if (parsed.data.type === 'coca:artifact:getState') {
    return { kind: 'getState' }
  }
  const checked = validateArtifactStateJson(parsed.data.state)
  if (!checked.ok) return null
  return { kind: 'setState', state: checked.normalized }
}
