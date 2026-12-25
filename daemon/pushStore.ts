import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { generateVapidKeyPair, type VapidKeyPair } from '../server/remote/webPushCrypto'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'

export const MAX_PUSH_SUBS_PER_DEVICE = 5
export const MAX_PUSH_SUBS_TOTAL = 50

export interface PushSubscriptionRecord {
  readonly id: number
  readonly deviceId: number
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly createdAt: number
  readonly lastUsedAt: number
  readonly lastError: string | null
}

interface RawVapidRow {
  readonly public_key: string
  readonly encrypted_private_key: Uint8Array | Buffer
}

interface RawSubRow {
  readonly id: number
  readonly device_id: number
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly created_at: number
  readonly last_used_at: number
  readonly last_error: string | null
}

function mapSubRow(row: RawSubRow): PushSubscriptionRecord {
  return {
    id: Number(row.id),
    deviceId: Number(row.device_id),
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    createdAt: Number(row.created_at),
    lastUsedAt: Number(row.last_used_at),
    lastError: row.last_error,
  }
}

export class PushStore {
  private readonly db: SqliteDatabase
  private readonly cipher: CredentialCipher
  private cachedVapid: VapidKeyPair | null = null
  private vapidInFlight: Promise<VapidKeyPair | null> | null = null

  constructor(db: SqliteDatabase, cipher: CredentialCipher) {
    this.db = db
    this.cipher = cipher
  }

  /**
   * Loads or generates the single daemon VAPID keypair. Fails closed (returns `null`)
   * when the credential cipher is unavailable or decryption fails.
   */
  async getOrCreateVapidKeys(): Promise<VapidKeyPair | null> {
    if (this.cachedVapid) return this.cachedVapid
    if (this.vapidInFlight) return this.vapidInFlight
    const work = this.loadOrCreateVapidKeysInternal().finally(() => {
      this.vapidInFlight = null
    })
    this.vapidInFlight = work
    return work
  }

  private async loadOrCreateVapidKeysInternal(): Promise<VapidKeyPair | null> {
    if (!(await this.cipher.isAvailable())) return null
    const existing = await this.db.get<RawVapidRow>(
      'select public_key, encrypted_private_key from push_vapid_keys where id = 1'
    )
    if (existing) {
      try {
        // node:sqlite returns Uint8Array for BLOB columns; wrap in Buffer for AES-GCM `.equals()`.
        const decryptedB64 = await this.cipher.decrypt(Buffer.from(existing.encrypted_private_key))
        const privateKeyDer = Buffer.from(decryptedB64, 'base64')
        const pair: VapidKeyPair = { publicKey: existing.public_key, privateKeyDer }
        this.cachedVapid = pair
        return pair
      } catch {
        return null
      }
    }
    const generated = generateVapidKeyPair()
    const encrypted = await this.cipher.encrypt(generated.privateKeyDer.toString('base64'))
    await this.db.run(
      'insert or ignore into push_vapid_keys (id, public_key, encrypted_private_key, created_at) values (1, ?, ?, ?)',
      generated.publicKey,
      encrypted,
      Date.now()
    )
    const saved = await this.db.get<RawVapidRow>(
      'select public_key, encrypted_private_key from push_vapid_keys where id = 1'
    )
    if (!saved) return null
    try {
      const decryptedB64 = await this.cipher.decrypt(Buffer.from(saved.encrypted_private_key))
      const pair: VapidKeyPair = {
        publicKey: saved.public_key,
        privateKeyDer: Buffer.from(decryptedB64, 'base64'),
      }
      this.cachedVapid = pair
      return pair
    } catch {
      return null
    }
  }

  async upsertSubscription(params: {
    readonly deviceId: number
    readonly endpoint: string
    readonly p256dh: string
    readonly auth: string
    readonly nowMs?: number
  }): Promise<{ ok: true } | { ok: false; reason: 'device_limit' | 'global_limit' }> {
    const now = params.nowMs ?? Date.now()
    return this.db.transaction(async (tx) => {
      const existing = await tx.get<{ id: number; device_id: number }>(
        'select id, device_id from push_subscriptions where endpoint = ?',
        params.endpoint
      )
      if (!existing || Number(existing.device_id) !== params.deviceId) {
        const devCount = await tx.get<{ count: number }>(
          'select count(*) as count from push_subscriptions where device_id = ?',
          params.deviceId
        )
        if (Number(devCount?.count ?? 0) >= MAX_PUSH_SUBS_PER_DEVICE) {
          return { ok: false as const, reason: 'device_limit' as const }
        }
      }
      if (!existing) {
        const totalCount = await tx.get<{ count: number }>(
          'select count(*) as count from push_subscriptions'
        )
        if (Number(totalCount?.count ?? 0) >= MAX_PUSH_SUBS_TOTAL) {
          return { ok: false as const, reason: 'global_limit' as const }
        }
      }
      await tx.run(
        `insert into push_subscriptions (device_id, endpoint, p256dh, auth, created_at, last_used_at, last_error)
         values (?, ?, ?, ?, ?, ?, null)
         on conflict(endpoint) do update set
           device_id = excluded.device_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           last_used_at = excluded.last_used_at,
           last_error = null`,
        params.deviceId,
        params.endpoint,
        params.p256dh,
        params.auth,
        now,
        now
      )
      return { ok: true as const }
    })
  }

  async countForDevice(deviceId: number): Promise<number> {
    const row = await this.db.get<{ count: number }>(
      'select count(*) as count from push_subscriptions where device_id = ?',
      deviceId
    )
    return Number(row?.count ?? 0)
  }

  async listDeliverableSubscriptions(nowMs = Date.now()): Promise<PushSubscriptionRecord[]> {
    const rows = await this.db.all<RawSubRow>(
      `select s.id, s.device_id, s.endpoint, s.p256dh, s.auth, s.created_at, s.last_used_at, s.last_error
       from push_subscriptions s
       join remote_devices d on d.id = s.device_id
       where d.revoked_at is null
         and (d.expires_at is null or d.expires_at > ?)
         and d.role in ('owner', 'operator')
       order by s.last_used_at desc`,
      new Date(nowMs).toISOString()
    )
    return rows.map(mapSubRow)
  }

  async listForDevice(deviceId: number, nowMs = Date.now()): Promise<PushSubscriptionRecord[]> {
    const rows = await this.db.all<RawSubRow>(
      `select s.id, s.device_id, s.endpoint, s.p256dh, s.auth, s.created_at, s.last_used_at, s.last_error
       from push_subscriptions s
       join remote_devices d on d.id = s.device_id
       where s.device_id = ?
         and d.revoked_at is null
         and (d.expires_at is null or d.expires_at > ?)
         and d.role in ('owner', 'operator')
       order by s.last_used_at desc`,
      deviceId,
      new Date(nowMs).toISOString()
    )
    return rows.map(mapSubRow)
  }

  async removeByDevice(deviceId: number): Promise<void> {
    await this.db.run('delete from push_subscriptions where device_id = ?', deviceId)
  }

  async removeByEndpoint(deviceId: number, endpoint: string): Promise<void> {
    await this.db.run(
      'delete from push_subscriptions where device_id = ? and endpoint = ?',
      deviceId,
      endpoint
    )
  }

  async removeById(id: number): Promise<void> {
    await this.db.run('delete from push_subscriptions where id = ?', id)
  }

  async markUsed(id: number, nowMs = Date.now()): Promise<void> {
    await this.db.run(
      'update push_subscriptions set last_used_at = ?, last_error = null where id = ?',
      nowMs,
      id
    )
  }

  async markError(id: number, error: string): Promise<void> {
    await this.db.run(
      'update push_subscriptions set last_error = ? where id = ?',
      error.slice(0, 200),
      id
    )
  }
}
