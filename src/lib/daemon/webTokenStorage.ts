import { z } from 'zod'
import { CF_ACCESS_EXPIRED_MESSAGE, isCfAccessInvalidResponse } from './cfAccessResponse'
import { DaemonRpcError } from './daemonClient'

const OWNER_TOKEN_KEY = 'coca:web:deviceToken'
const VIEWER_TOKEN_KEY = 'coca:web:viewerToken'
const PENDING_VIEWER_INVITE_KEY = 'coca:web:pendingViewerInvite'
const VIEWER_HASH_PREFIX = '#viewer='

export type ActiveTokenSlot = 'owner' | 'viewer'

export interface StoredWebToken {
  readonly token: string
  readonly slot: ActiveTokenSlot
}

const viewerRedeemResponseSchema = z.object({
  deviceToken: z.string().min(1),
  deviceName: z.string().min(1),
  role: z.literal('viewer'),
  expiresAt: z.string().nullable().optional(),
})

export type ViewerRedeemResponse = z.infer<typeof viewerRedeemResponseSchema>

export function readOwnerToken(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(OWNER_TOKEN_KEY) : null
  } catch {
    return null
  }
}

export function writeOwnerToken(token: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (token) localStorage.setItem(OWNER_TOKEN_KEY, token)
    else localStorage.removeItem(OWNER_TOKEN_KEY)
  } catch {
    // Storage unavailable.
  }
}

export function readViewerToken(): string | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(VIEWER_TOKEN_KEY) : null
  } catch {
    return null
  }
}

export function writeViewerToken(token: string | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    if (token) sessionStorage.setItem(VIEWER_TOKEN_KEY, token)
    else sessionStorage.removeItem(VIEWER_TOKEN_KEY)
  } catch {
    // Storage unavailable.
  }
}

export function readInitialWebToken(): StoredWebToken | null {
  const owner = readOwnerToken()
  if (owner) return { token: owner, slot: 'owner' }
  const viewer = readViewerToken()
  if (viewer) return { token: viewer, slot: 'viewer' }
  return null
}

export function readPendingViewerInvite(): string | null {
  try {
    return typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem(PENDING_VIEWER_INVITE_KEY)
      : null
  } catch {
    return null
  }
}

export function writePendingViewerInvite(token: string | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    if (token) sessionStorage.setItem(PENDING_VIEWER_INVITE_KEY, token)
    else sessionStorage.removeItem(PENDING_VIEWER_INVITE_KEY)
  } catch {
    // Storage unavailable.
  }
}

/**
 * Extracts a `#viewer=<invite>` fragment from the current URL, strips it via `history.replaceState`,
 * and persists it in tab-scoped `sessionStorage` so Retry or Cloudflare Access sign-in reload can
 * resume redemption without losing the invite.
 */
export function consumeViewerInviteFromHash(): string | null {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash ?? ''
  if (!hash.startsWith(VIEWER_HASH_PREFIX)) return readPendingViewerInvite()
  const raw = hash.slice(VIEWER_HASH_PREFIX.length).trim()
  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
  } catch {
    // Ignore restricted history environments.
  }
  if (raw.length === 0) return readPendingViewerInvite()
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    decoded = raw
  }
  writePendingViewerInvite(decoded)
  return decoded
}

export async function redeemViewerInviteHttp(
  baseUrl: string,
  inviteToken: string,
  fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<ViewerRedeemResponse> {
  const normalized = baseUrl.replace(/\/+$/, '')
  const response = await fetchImpl(`${normalized}/api/viewer/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ inviteToken }),
    redirect: 'manual',
  })
  if (await isCfAccessInvalidResponse(response)) {
    throw new DaemonRpcError(403, 'cf_access_invalid', CF_ACCESS_EXPIRED_MESSAGE)
  }
  if (!response.ok) {
    if (response.status === 429) {
      throw new DaemonRpcError(429, 'rate_limited', 'Too many viewer link attempts. Wait a moment.')
    }
    throw new DaemonRpcError(
      response.status,
      'bad_code',
      'Viewer link is invalid, expired, or already used.'
    )
  }
  return viewerRedeemResponseSchema.parse(await response.json())
}
