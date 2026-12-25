/**
 * remote/auth — device pairing and request authentication.
 *
 * The pairing code is a CSPRNG six-digit number, single-use and short-lived;
 * the rate limits are what make six digits safe to type. The real secret is
 * the 256-bit device token issued on a successful pair — main keeps only its
 * SHA-256 hash and compares with crypto.timingSafeEqual.
 *
 * All outcomes are typed results; nothing here throws for expected failures.
 *
 * External pairing contract (binding for the HTTP layer): `bad_code` outcomes
 * — wrong, expired, or missing code alike — MUST map to one byte-identical 403
 * body, so the response never reveals whether a pairing was pending. Only
 * `rate_limited` may answer differently (429).
 */

import { createHash, randomInt, timingSafeEqual } from 'node:crypto'
import {
  hashDeviceToken,
  generateDeviceToken,
  RemoteDeviceStore,
  type DeviceRole,
  type RemoteDeviceRow,
} from './devices'
import { ViewerInviteRegistry, type ViewerInviteCreated } from './viewerInvites'

const PAIRING_TTL_MS = 5 * 60_000
const ATTEMPTS_WINDOW_MS = 5 * 60_000
const MAX_ATTEMPTS_PER_IP = 5
const GLOBAL_LOCKOUT_ATTEMPTS = 20

export type PairResult =
  | { ok: true; deviceToken: string; device: RemoteDeviceRow }
  | { ok: false; reason: 'rate_limited' | 'bad_code' }

interface Attempt {
  ip: string
  at: number
}

interface PendingPairing {
  code: string
  expiresAt: number
}

export class RemoteAuth {
  private readonly store: RemoteDeviceStore
  private readonly now: () => number
  private readonly viewerInvites: ViewerInviteRegistry
  private pending: PendingPairing | null = null
  private attempts: Attempt[] = []
  private readonly revokeListeners = new Set<(deviceId: number) => void>()
  private readonly roleListeners = new Set<(deviceId: number, role: DeviceRole) => void>()

  constructor(store: RemoteDeviceStore, now: () => number = Date.now) {
    this.store = store
    this.now = now
    this.viewerInvites = new ViewerInviteRegistry(now)
  }

  /** Starts the one allowed pending pairing. Any previous one is replaced. */
  beginPairing(): { code: string; expiresAt: number } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    this.pending = { code, expiresAt: this.now() + PAIRING_TTL_MS }
    return { code, expiresAt: this.pending.expiresAt }
  }

  async pair(code: string, deviceName: string, ip: string): Promise<PairResult> {
    if (this.isRateLimited(ip)) return { ok: false, reason: 'rate_limited' }
    this.recordAttempt(ip)

    const pending = this.pending
    if (!pending) return { ok: false, reason: 'bad_code' }
    if (this.now() > pending.expiresAt) {
      this.pending = null
      return { ok: false, reason: 'bad_code' }
    }
    // Constant-time over a six-digit code is not load-bearing (rate limits
    // are), but it costs nothing and keeps the hot path uniform.
    if (!safeEqualStrings(code, pending.code)) {
      return { ok: false, reason: 'bad_code' }
    }

    // Single use: consume before anything else can observe it.
    this.pending = null
    const deviceToken = generateDeviceToken()
    const tokenHash = hashDeviceToken(deviceToken)
    const id = await this.store.create(deviceName, tokenHash, new Date(this.now()))
    const device = (await this.store.list()).find((row) => row.id === id)
    if (!device) return { ok: false, reason: 'bad_code' }
    return { ok: true, deviceToken, device }
  }

  /** Mints a single-use time-bounded Read-Only Viewer Invite token (15m redeem TTL). */
  createViewerInvite(input?: {
    readonly name?: string
    readonly deviceTtlMinutes?: number
  }): ViewerInviteCreated {
    return this.viewerInvites.create(input)
  }

  /** Redeems a single-use viewer invite into a time-limited `role: 'viewer'` device token. */
  async redeemViewerInvite(inviteToken: string, ip: string): Promise<PairResult> {
    const consumed = this.viewerInvites.consume(inviteToken, ip)
    if (!consumed.ok) return consumed
    const nowMs = this.now()
    const deviceToken = generateDeviceToken()
    const tokenHash = hashDeviceToken(deviceToken)
    const expiresAt = new Date(nowMs + consumed.deviceTtlMs)
    const id = await this.store.create(
      consumed.name,
      tokenHash,
      new Date(nowMs),
      'viewer',
      expiresAt
    )
    const device = (await this.store.list()).find((row) => row.id === id)
    if (!device) return { ok: false, reason: 'bad_code' }
    return { ok: true, deviceToken, device }
  }

  /** Verifies a bearer token and touches the device's last-seen stamp (skipping expired rows). */
  async verify(token: string): Promise<RemoteDeviceRow | null> {
    const nowMs = this.now()
    const nowDate = new Date(nowMs)
    const tokenHash = createHash('sha256').update(token, 'utf8').digest()
    for (const row of await this.store.list()) {
      if (row.revokedAt !== null) continue
      if (row.expiresAt !== null && Date.parse(row.expiresAt) <= nowMs) continue
      const stored = Buffer.from(row.tokenHash, 'hex')
      if (stored.length === tokenHash.length && timingSafeEqual(stored, tokenHash)) {
        await this.store.touch(row.id, nowDate)
        // Fresh read so the returned row carries the new last-seen stamp.
        return this.store.findActiveByHash(tokenHash.toString('hex'), nowDate)
      }
    }
    return null
  }

  /** Cancels a pending pairing without consuming the attempt budget. */
  cancelPending(): void {
    this.pending = null
  }

  /** Read-only check that `deviceId` has not been revoked or expired (does not write `last_seen_at`). */
  isDeviceActive(deviceId: number): Promise<boolean> {
    return this.store.isActive(deviceId, new Date(this.now()))
  }

  /** Read-only active role lookup (does not write `last_seen_at`). */
  getDeviceRole(deviceId: number): Promise<DeviceRole | null> {
    return this.store.getActiveRole(deviceId, new Date(this.now()))
  }

  /** Subscribes to role changes so downgraded devices drop privileged streams/tickets immediately. */
  onRoleChange(listener: (deviceId: number, role: DeviceRole) => void): () => void {
    this.roleListeners.add(listener)
    return () => {
      this.roleListeners.delete(listener)
    }
  }

  /** Updates a device's role atomically and notifies subscribers immediately on success. */
  async setDeviceRole(
    deviceId: number,
    role: DeviceRole
  ): Promise<'ok' | 'not_found' | 'last_owner' | 'expiring_device'> {
    const result = await this.store.setRole(deviceId, role, new Date(this.now()))
    if (result === 'ok') {
      for (const listener of [...this.roleListeners]) {
        try {
          listener(deviceId, role)
        } catch {
          // One failing listener must not prevent other stores from enforcing downgrades.
        }
      }
    }
    return result
  }

  /** Subscribes to device revocations so live WS/SSE/cookie/ticket stores drop immediately. */
  onRevoke(listener: (deviceId: number) => void): () => void {
    this.revokeListeners.add(listener)
    return () => {
      this.revokeListeners.delete(listener)
    }
  }

  /** Revokes a paired device immediately; its token stops verifying. */
  async revokeDevice(deviceId: number): Promise<boolean> {
    const revoked = await this.store.revoke(deviceId, new Date(this.now()))
    if (revoked) this.notifyRevoke(deviceId)
    return revoked
  }

  /** Revokes a paired device over RPC while refusing to remove the last active owner. */
  async revokeDeviceGuarded(deviceId: number): Promise<'ok' | 'not_found' | 'last_owner'> {
    const result = await this.store.revokeGuarded(deviceId, new Date(this.now()))
    if (result === 'ok') this.notifyRevoke(deviceId)
    return result
  }

  private notifyRevoke(deviceId: number): void {
    for (const listener of [...this.revokeListeners]) {
      try {
        listener(deviceId)
      } catch {
        // One failing listener must not prevent other stores from revoking.
      }
    }
  }

  private isRateLimited(ip: string): boolean {
    const cutoff = this.now() - ATTEMPTS_WINDOW_MS
    this.attempts = this.attempts.filter((attempt) => attempt.at >= cutoff)
    const byIp = this.attempts.filter((attempt) => attempt.ip === ip).length
    if (byIp >= MAX_ATTEMPTS_PER_IP) return true
    if (this.attempts.length >= GLOBAL_LOCKOUT_ATTEMPTS) return true
    return false
  }

  private recordAttempt(ip: string): void {
    this.attempts.push({ ip, at: this.now() })
  }
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    // Equalize work before failing: length alone must not leak the answer.
    timingSafeEqual(bufA, bufA)
    return false
  }
  return timingSafeEqual(bufA, bufB)
}
