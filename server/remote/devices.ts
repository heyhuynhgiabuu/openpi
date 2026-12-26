/**
 * remote/devices — SQLite store for paired remote devices.
 *
 * Only the SHA-256 hash of each device token is persisted; the raw token
 * exists exactly once, in the pairing response. Revocation is immediate:
 * verification matches against active (non-revoked) rows only.
 */

import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

export const DEVICE_ROLES = ['owner', 'operator', 'viewer'] as const
export const deviceRoleSchema = z.enum(DEVICE_ROLES)
export type DeviceRole = z.infer<typeof deviceRoleSchema>

export interface RemoteDeviceRow {
  id: number
  name: string
  role: DeviceRole
  tokenHash: string
  createdAt: string
  lastSeenAt: string | null
  revokedAt: string | null
  expiresAt: string | null
}

export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** 256 bits of entropy, URL-safe: the only secret a paired device ever holds. */
export function generateDeviceToken(): string {
  return randomBytes(32).toString('base64url')
}

const CREATE_TABLE = `
  create table if not exists remote_devices (
    id integer primary key autoincrement,
    name text not null,
    role text not null default 'owner' check (role in ('owner', 'operator', 'viewer')),
    token_hash text not null unique,
    created_at text not null,
    last_seen_at text,
    revoked_at text,
    expires_at text
  )
`

export class RemoteDeviceStore {
  private readonly db: SqliteDatabase

  private constructor(db: SqliteDatabase) {
    this.db = db
  }

  static async open(db: SqliteDatabase): Promise<RemoteDeviceStore> {
    await db.exec(CREATE_TABLE)
    const columns = await db.all<{ name: string }>('pragma table_info(remote_devices)')
    if (!columns.some((col) => col.name === 'role')) {
      await db.exec(
        "alter table remote_devices add column role text not null default 'owner' check (role in ('owner', 'operator', 'viewer'))"
      )
    }
    if (!columns.some((col) => col.name === 'expires_at')) {
      await db.exec('alter table remote_devices add column expires_at text')
    }
    return new RemoteDeviceStore(db)
  }

  async create(
    name: string,
    tokenHash: string,
    now: Date,
    role: DeviceRole = 'owner',
    expiresAt: Date | null = null
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.run(
        'insert into remote_devices (name, role, token_hash, created_at, expires_at) values (?, ?, ?, ?, ?)',
        name,
        role,
        tokenHash,
        now.toISOString(),
        expiresAt ? expiresAt.toISOString() : null
      )
      const row = await tx.get<{ id: number }>('select last_insert_rowid() as id')
      if (!row) throw new Error('Failed to read inserted remote device id')
      return Number(row.id)
    })
  }

  async list(): Promise<RemoteDeviceRow[]> {
    const rows = await this.db.all<RemoteDeviceRow>(
      `select id,
              name,
              role,
              token_hash as tokenHash,
              created_at as createdAt,
              last_seen_at as lastSeenAt,
              revoked_at as revokedAt,
              expires_at as expiresAt
       from remote_devices
       order by id`
    )
    return rows.map((row) => ({ ...row, id: Number(row.id) }))
  }

  /** Active (non-revoked, non-expired) device for a token hash, or null. */
  async findActiveByHash(
    tokenHash: string,
    now: Date = new Date()
  ): Promise<RemoteDeviceRow | null> {
    const row = await this.db.get<RemoteDeviceRow>(
      `select id,
              name,
              role,
              token_hash as tokenHash,
              created_at as createdAt,
              last_seen_at as lastSeenAt,
              revoked_at as revokedAt,
              expires_at as expiresAt
       from remote_devices
       where token_hash = ? and revoked_at is null and (expires_at is null or expires_at > ?)`,
      tokenHash,
      now.toISOString()
    )
    return row ? { ...row, id: Number(row.id) } : null
  }

  /** Read-only active role lookup (no `last_seen_at` write) for hot-path auth checks. */
  async getActiveRole(id: number, now: Date = new Date()): Promise<DeviceRole | null> {
    const row = await this.db.get<{ role: string }>(
      'select role from remote_devices where id = ? and revoked_at is null and (expires_at is null or expires_at > ?)',
      id,
      now.toISOString()
    )
    if (!row) return null
    const parsed = deviceRoleSchema.safeParse(row.role)
    return parsed.success ? parsed.data : null
  }

  /** Atomically updates role while refusing to demote the last active owner or modify expiring devices. */
  async setRole(
    id: number,
    role: DeviceRole,
    now: Date = new Date()
  ): Promise<'ok' | 'not_found' | 'last_owner' | 'expiring_device'> {
    const nowIso = now.toISOString()
    return this.db.transaction(async (tx) => {
      const target = await tx.get<{ role: string; expires_at: string | null }>(
        'select role, expires_at from remote_devices where id = ? and revoked_at is null and (expires_at is null or expires_at > ?)',
        id,
        nowIso
      )
      if (!target) return 'not_found'
      if (target.expires_at !== null) return 'expiring_device'
      if (target.role === 'owner' && role !== 'owner') {
        const owners = await tx.get<{ count: number }>(
          "select count(*) as count from remote_devices where role = 'owner' and revoked_at is null and (expires_at is null or expires_at > ?)",
          nowIso
        )
        if (Number(owners?.count ?? 0) <= 1) return 'last_owner'
      }
      await tx.run(
        'update remote_devices set role = ? where id = ? and revoked_at is null',
        role,
        id
      )
      return 'ok'
    })
  }

  /** Read-only active check (no `last_seen_at` write) for high-frequency file/media reads. */
  async isActive(id: number, now: Date = new Date()): Promise<boolean> {
    const row = await this.db.get<{ id: number }>(
      'select id from remote_devices where id = ? and revoked_at is null and (expires_at is null or expires_at > ?)',
      id,
      now.toISOString()
    )
    return row !== undefined
  }

  async touch(id: number, now: Date): Promise<void> {
    await this.db.run(
      'update remote_devices set last_seen_at = ? where id = ?',
      now.toISOString(),
      id
    )
  }

  async revoke(id: number, now: Date): Promise<boolean> {
    const changes = await this.db.runCounted(
      'update remote_devices set revoked_at = ? where id = ? and revoked_at is null',
      now.toISOString(),
      id
    )
    return changes > 0
  }

  /** Atomically revokes a device while refusing to remove the last active owner. */
  async revokeGuarded(id: number, now: Date): Promise<'ok' | 'not_found' | 'last_owner'> {
    const nowIso = now.toISOString()
    return this.db.transaction(async (tx) => {
      const target = await tx.get<{ role: string }>(
        'select role from remote_devices where id = ? and revoked_at is null and (expires_at is null or expires_at > ?)',
        id,
        nowIso
      )
      if (!target) return 'not_found'
      if (target.role === 'owner') {
        const owners = await tx.get<{ count: number }>(
          "select count(*) as count from remote_devices where role = 'owner' and revoked_at is null and (expires_at is null or expires_at > ?)",
          nowIso
        )
        if (Number(owners?.count ?? 0) <= 1) return 'last_owner'
      }
      await tx.run(
        'update remote_devices set revoked_at = ? where id = ? and revoked_at is null',
        nowIso,
        id
      )
      return 'ok'
    })
  }
}
