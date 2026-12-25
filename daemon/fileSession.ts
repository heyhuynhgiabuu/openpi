import { createHash, randomBytes } from 'node:crypto'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'

export const FILE_SESSION_COOKIE_NAME = 'coca_file_session'
export const FILE_SESSION_TTL_MS = 30 * 60_000
const MAX_SESSIONS_PER_DEVICE = 8
const MAX_GLOBAL_SESSIONS = 256

const CREATE_FILE_SESSIONS_SQL = `
  create table if not exists file_sessions (
    token_hash text primary key,
    device_id integer not null,
    created_at integer not null,
    expires_at integer not null
  );
  create index if not exists idx_file_sessions_device on file_sessions(device_id);
  create index if not exists idx_file_sessions_expires on file_sessions(expires_at);
`

interface FileSessionEntry {
  readonly deviceId: number
  readonly expiresAt: number
}

function hashCookieToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function extractFileSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null
  for (const rawPart of cookieHeader.split(';')) {
    const part = rawPart.trim()
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const name = part.slice(0, eq).trim()
    if (name !== FILE_SESSION_COOKIE_NAME) continue
    const value = part.slice(eq + 1).trim()
    return value.length >= 16 && value.length <= 256 ? value : null
  }
  return null
}

/**
 * Bounded in-memory cookie store scoped strictly to `/api/files/`.
 * Never stores raw device tokens; each entry hashes a separate 256-bit opaque
 * cookie token mapped to `deviceId` and checked against live device status.
 */
export class FileSessionStore {
  private readonly entries = new Map<string, FileSessionEntry>()
  private readonly now: () => number
  private readonly ttlMs: number
  private db: SqliteDatabase | null

  constructor(options: { now?: () => number; ttlMs?: number; db?: SqliteDatabase } = {}) {
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? FILE_SESSION_TTL_MS
    this.db = options.db ?? null
  }

  /** Attaches SQLite backing store, prunes expired rows, and hydrates valid sessions across restarts. */
  async init(db?: SqliteDatabase): Promise<void> {
    if (db) this.db = db
    if (!this.db) return
    await this.db.exec(CREATE_FILE_SESSIONS_SQL)
    const nowMs = this.now()
    await this.db.run('delete from file_sessions where expires_at <= ?', nowMs)
    const rows = await this.db.all<{
      token_hash: string
      device_id: number
      expires_at: number
    }>(
      'select token_hash, device_id, expires_at from file_sessions where expires_at > ? order by created_at asc',
      nowMs
    )
    this.entries.clear()
    for (const row of rows) {
      this.entries.set(row.token_hash, {
        deviceId: Number(row.device_id),
        expiresAt: Number(row.expires_at),
      })
    }
    this.enforceGlobalCap(MAX_GLOBAL_SESSIONS)
  }

  mint(deviceId: number): { token: string; ttlSeconds: number } {
    const minted = this.allocate(deviceId)
    if (this.db) {
      void this.db
        .run(
          'insert into file_sessions (token_hash, device_id, created_at, expires_at) values (?, ?, ?, ?)',
          minted.hash,
          deviceId,
          minted.createdAt,
          minted.expiresAt
        )
        .catch(() => undefined)
    }
    return { token: minted.token, ttlSeconds: minted.ttlSeconds }
  }

  async mintDurable(deviceId: number): Promise<{ token: string; ttlSeconds: number }> {
    const minted = this.allocate(deviceId)
    if (this.db) {
      try {
        await this.db.run(
          'insert into file_sessions (token_hash, device_id, created_at, expires_at) values (?, ?, ?, ?)',
          minted.hash,
          deviceId,
          minted.createdAt,
          minted.expiresAt
        )
      } catch (err) {
        this.entries.delete(minted.hash)
        throw err
      }
      if (!this.entries.has(minted.hash)) {
        void this.db
          .run('delete from file_sessions where token_hash = ?', minted.hash)
          .catch(() => undefined)
      }
    }
    return { token: minted.token, ttlSeconds: minted.ttlSeconds }
  }

  private allocate(deviceId: number): {
    token: string
    hash: string
    ttlSeconds: number
    createdAt: number
    expiresAt: number
  } {
    this.pruneExpired()
    const token = randomBytes(32).toString('base64url')
    const hash = hashCookieToken(token)
    const nowMs = this.now()
    const expiresAt = nowMs + this.ttlMs
    this.enforceCapForDevice(deviceId)
    this.enforceGlobalCap()
    this.entries.set(hash, { deviceId, expiresAt })
    return { token, hash, ttlSeconds: Math.floor(this.ttlMs / 1000), createdAt: nowMs, expiresAt }
  }

  async verify(
    cookieHeader: string | undefined,
    isDeviceActive: (deviceId: number) => Promise<boolean>
  ): Promise<number | null> {
    const token = extractFileSessionCookie(cookieHeader)
    if (!token) return null
    const hash = hashCookieToken(token)
    const entry = this.entries.get(hash)
    if (!entry) return null
    if (this.now() >= entry.expiresAt) {
      this.entries.delete(hash)
      this.deleteHashFromDb(hash)
      return null
    }
    const active = await isDeviceActive(entry.deviceId).catch(() => false)
    if (!active) {
      this.dropDevice(entry.deviceId)
      return null
    }
    return entry.deviceId
  }

  revoke(cookieHeader: string | undefined): void {
    const token = extractFileSessionCookie(cookieHeader)
    if (!token) return
    const hash = hashCookieToken(token)
    this.entries.delete(hash)
    this.deleteHashFromDb(hash)
  }

  async revokeDurable(cookieHeader: string | undefined): Promise<void> {
    const token = extractFileSessionCookie(cookieHeader)
    if (!token) return
    const hash = hashCookieToken(token)
    this.entries.delete(hash)
    if (this.db) {
      await this.db.run('delete from file_sessions where token_hash = ?', hash)
    }
  }

  dropDevice(deviceId: number): void {
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId === deviceId) this.entries.delete(hash)
    }
    if (this.db) {
      void this.db
        .run('delete from file_sessions where device_id = ?', deviceId)
        .catch(() => undefined)
    }
  }

  /** Clears the in-memory cache on shutdown without deleting durable SQLite rows. */
  clear(): void {
    this.entries.clear()
  }

  private deleteHashFromDb(hash: string): void {
    if (!this.db) return
    void this.db.run('delete from file_sessions where token_hash = ?', hash).catch(() => undefined)
  }

  private pruneExpired(): void {
    const nowMs = this.now()
    for (const [hash, entry] of this.entries) {
      if (nowMs >= entry.expiresAt) {
        this.entries.delete(hash)
        this.deleteHashFromDb(hash)
      }
    }
  }

  private enforceCapForDevice(deviceId: number): void {
    const hashes: string[] = []
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId === deviceId) hashes.push(hash)
    }
    while (hashes.length >= MAX_SESSIONS_PER_DEVICE) {
      const oldestHash = hashes.shift()
      if (!oldestHash) break
      this.entries.delete(oldestHash)
      this.deleteHashFromDb(oldestHash)
    }
  }

  private enforceGlobalCap(maxSize = MAX_GLOBAL_SESSIONS - 1): void {
    while (this.entries.size > maxSize) {
      const oldest = this.entries.keys().next().value
      if (typeof oldest !== 'string') break
      this.entries.delete(oldest)
      this.deleteHashFromDb(oldest)
    }
  }
}

export function formatFileSessionSetCookie(
  token: string,
  ttlSeconds: number,
  secure: boolean
): string {
  const attrs = [
    `${FILE_SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/api/files/',
    `Max-Age=${Math.max(0, Math.floor(ttlSeconds))}`,
  ]
  if (secure) attrs.push('Secure')
  return attrs.join('; ')
}

export function formatFileSessionClearCookie(secure: boolean): string {
  const attrs = [
    `${FILE_SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/api/files/',
    'Max-Age=0',
  ]
  if (secure) attrs.push('Secure')
  return attrs.join('; ')
}
