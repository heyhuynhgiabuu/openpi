/**
 * remote/devices — SQLite store for paired remote devices.
 *
 * Only the SHA-256 hash of each device token is persisted; the raw token
 * exists exactly once, in the pairing response. Revocation is immediate:
 * verification matches against active (non-revoked) rows only.
 */

import { createHash, randomBytes } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

export interface RemoteDeviceRow {
  id: number
  name: string
  tokenHash: string
  createdAt: string
  lastSeenAt: string | null
  revokedAt: string | null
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
    token_hash text not null unique,
    created_at text not null,
    last_seen_at text,
    revoked_at text
  )
`

export class RemoteDeviceStore {
  private readonly db: SqliteDatabase

  private constructor(db: SqliteDatabase) {
    this.db = db
  }

  static async open(db: SqliteDatabase): Promise<RemoteDeviceStore> {
    await db.exec(CREATE_TABLE)
    return new RemoteDeviceStore(db)
  }

  async create(name: string, tokenHash: string, now: Date): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.run(
        'insert into remote_devices (name, token_hash, created_at) values (?, ?, ?)',
        name,
        tokenHash,
        now.toISOString()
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
              token_hash as tokenHash,
              created_at as createdAt,
              last_seen_at as lastSeenAt,
              revoked_at as revokedAt
       from remote_devices
       order by id`
    )
    return rows.map((row) => ({ ...row, id: Number(row.id) }))
  }

  /** Active (non-revoked) device for a token hash, or null. */
  async findActiveByHash(tokenHash: string): Promise<RemoteDeviceRow | null> {
    const row = await this.db.get<RemoteDeviceRow>(
      `select id,
              name,
              token_hash as tokenHash,
              created_at as createdAt,
              last_seen_at as lastSeenAt,
              revoked_at as revokedAt
       from remote_devices
       where token_hash = ? and revoked_at is null`,
      tokenHash
    )
    return row ? { ...row, id: Number(row.id) } : null
  }

  /** Read-only active check (no `last_seen_at` write) for high-frequency file/media reads. */
  async isActive(id: number): Promise<boolean> {
    const row = await this.db.get<{ id: number }>(
      'select id from remote_devices where id = ? and revoked_at is null',
      id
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
}
