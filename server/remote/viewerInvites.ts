import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const VIEWER_INVITE_REDEEM_TTL_MS = 15 * 60_000
export const MAX_PENDING_VIEWER_INVITES = 20
export const MIN_VIEWER_DEVICE_TTL_MINUTES = 15
export const DEFAULT_VIEWER_DEVICE_TTL_MINUTES = 24 * 60
export const MAX_VIEWER_DEVICE_TTL_MINUTES = 7 * 24 * 60

const ATTEMPTS_WINDOW_MS = 5 * 60_000
const MAX_ATTEMPTS_PER_IP = 5
const GLOBAL_LOCKOUT_ATTEMPTS = 20

export interface ViewerInviteCreated {
  readonly inviteToken: string
  readonly inviteExpiresAt: number
  readonly deviceTtlMinutes: number
  readonly name: string
}

interface PendingViewerInvite {
  readonly tokenHash: Buffer
  readonly name: string
  readonly inviteExpiresAt: number
  readonly deviceTtlMs: number
}

/**
 * In-memory registry of single-use SHA-256-hashed Read-Only Viewer Invite tokens.
 * Uses an independent rate-limit bucket from `/api/pair` so viewer probes cannot DoS owner pairing.
 */
export class ViewerInviteRegistry {
  private readonly now: () => number
  private pending: PendingViewerInvite[] = []
  private attempts: Array<{ ip: string; at: number }> = []

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  create(
    input: { readonly name?: string; readonly deviceTtlMinutes?: number } = {}
  ): ViewerInviteCreated {
    const now = this.now()
    this.pruneExpired(now)
    const rawName = (input.name ?? 'Viewer Link').trim()
    const name = (rawName.length > 0 ? rawName : 'Viewer Link').slice(0, 64)
    const ttlMinutes = Math.max(
      MIN_VIEWER_DEVICE_TTL_MINUTES,
      Math.min(
        MAX_VIEWER_DEVICE_TTL_MINUTES,
        Math.floor(input.deviceTtlMinutes ?? DEFAULT_VIEWER_DEVICE_TTL_MINUTES)
      )
    )
    const inviteToken = randomBytes(24).toString('base64url')
    const tokenHash = createHash('sha256').update(inviteToken, 'utf8').digest()
    const inviteExpiresAt = now + VIEWER_INVITE_REDEEM_TTL_MS
    while (this.pending.length >= MAX_PENDING_VIEWER_INVITES) {
      this.pending.shift()
    }
    this.pending.push({
      tokenHash,
      name,
      inviteExpiresAt,
      deviceTtlMs: ttlMinutes * 60_000,
    })
    return { inviteToken, inviteExpiresAt, deviceTtlMinutes: ttlMinutes, name }
  }

  consume(
    inviteToken: string,
    ip: string
  ):
    | { readonly ok: true; readonly name: string; readonly deviceTtlMs: number }
    | { readonly ok: false; readonly reason: 'rate_limited' | 'bad_code' } {
    const now = this.now()
    if (this.isRateLimited(ip, now)) return { ok: false, reason: 'rate_limited' }
    this.attempts.push({ ip, at: now })
    this.pruneExpired(now)

    const candidate = createHash('sha256').update(inviteToken, 'utf8').digest()
    let matchedIndex = -1
    for (let i = 0; i < this.pending.length; i += 1) {
      const entry = this.pending[i]
      if (
        entry &&
        entry.tokenHash.length === candidate.length &&
        timingSafeEqual(entry.tokenHash, candidate)
      ) {
        matchedIndex = i
      }
    }
    if (matchedIndex === -1) return { ok: false, reason: 'bad_code' }
    const [consumed] = this.pending.splice(matchedIndex, 1)
    if (!consumed) return { ok: false, reason: 'bad_code' }
    return { ok: true, name: consumed.name, deviceTtlMs: consumed.deviceTtlMs }
  }

  private pruneExpired(now: number): void {
    this.pending = this.pending.filter((entry) => entry.inviteExpiresAt > now)
  }

  private isRateLimited(ip: string, now: number): boolean {
    const cutoff = now - ATTEMPTS_WINDOW_MS
    this.attempts = this.attempts.filter((a) => a.at >= cutoff)
    const byIp = this.attempts.filter((a) => a.ip === ip).length
    return byIp >= MAX_ATTEMPTS_PER_IP || this.attempts.length >= GLOBAL_LOCKOUT_ATTEMPTS
  }
}
