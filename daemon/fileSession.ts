import { createHash, randomBytes } from 'node:crypto'

export const FILE_SESSION_COOKIE_NAME = 'openpi_file_session'
export const FILE_SESSION_TTL_MS = 30 * 60_000
const MAX_SESSIONS_PER_DEVICE = 8
const MAX_GLOBAL_SESSIONS = 256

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

  constructor(options: { now?: () => number; ttlMs?: number } = {}) {
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? FILE_SESSION_TTL_MS
  }

  mint(deviceId: number): { token: string; ttlSeconds: number } {
    this.pruneExpired()
    const token = randomBytes(32).toString('base64url')
    const hash = hashCookieToken(token)
    const nowMs = this.now()
    this.enforceCapForDevice(deviceId)
    this.enforceGlobalCap()
    this.entries.set(hash, { deviceId, expiresAt: nowMs + this.ttlMs })
    return { token, ttlSeconds: Math.floor(this.ttlMs / 1000) }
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
    this.entries.delete(hashCookieToken(token))
  }

  dropDevice(deviceId: number): void {
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId === deviceId) this.entries.delete(hash)
    }
  }

  clear(): void {
    this.entries.clear()
  }

  private pruneExpired(): void {
    const nowMs = this.now()
    for (const [hash, entry] of this.entries) {
      if (nowMs >= entry.expiresAt) this.entries.delete(hash)
    }
  }

  private enforceCapForDevice(deviceId: number): void {
    let count = 0
    let oldestHash: string | null = null
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId !== deviceId) continue
      count += 1
      if (oldestHash === null) oldestHash = hash
    }
    if (count >= MAX_SESSIONS_PER_DEVICE && oldestHash !== null) {
      this.entries.delete(oldestHash)
    }
  }

  private enforceGlobalCap(): void {
    while (this.entries.size >= MAX_GLOBAL_SESSIONS) {
      const oldest = this.entries.keys().next().value
      if (typeof oldest !== 'string') break
      this.entries.delete(oldest)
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
