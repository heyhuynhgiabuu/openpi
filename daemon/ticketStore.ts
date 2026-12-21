import { createHash, randomBytes } from 'node:crypto'

export const DEFAULT_TICKET_TTL_MS = 30_000
export const DEFAULT_MAX_TICKETS_PER_DEVICE = 16
export const DEFAULT_MAX_GLOBAL_TICKETS = 256
export const TICKET_FORMAT_RE = /^[A-Za-z0-9_-]{32,128}$/

interface StoredTicket<TPayload> {
  readonly deviceId: number
  readonly expiresAt: number
  readonly payload: TPayload
}

export interface ConsumedTicket<TPayload> {
  readonly deviceId: number
  readonly payload: TPayload
}

export interface MintedTicket {
  readonly ticket: string
  readonly expiresAt: number
  readonly ttlSeconds: number
}

export interface TicketStoreOptions {
  readonly ttlMs?: number
  readonly maxPerDevice?: number
  readonly maxGlobal?: number
  readonly now?: () => number
}

function hashTicket(rawTicket: string): string {
  return createHash('sha256').update(rawTicket, 'utf8').digest('hex')
}

/**
 * Bounded in-memory single-use ticket store for short-lived WebSocket upgrades
 * and streaming ticket uploads. Stores only SHA-256 digests of 256-bit CSPRNG tokens.
 */
export class TicketStore<TPayload> {
  private readonly entries = new Map<string, StoredTicket<TPayload>>()
  private readonly ttlMs: number
  private readonly maxPerDevice: number
  private readonly maxGlobal: number
  private readonly now: () => number

  constructor(options: TicketStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TICKET_TTL_MS
    this.maxPerDevice = options.maxPerDevice ?? DEFAULT_MAX_TICKETS_PER_DEVICE
    this.maxGlobal = options.maxGlobal ?? DEFAULT_MAX_GLOBAL_TICKETS
    this.now = options.now ?? Date.now
  }

  mint(deviceId: number, payload: TPayload): MintedTicket {
    this.pruneExpired()
    const nowMs = this.now()
    this.enforcePerDeviceCap(deviceId)
    this.enforceGlobalCap()
    const ticket = randomBytes(32).toString('base64url')
    const expiresAt = nowMs + this.ttlMs
    this.entries.set(hashTicket(ticket), { deviceId, expiresAt, payload })
    return { ticket, expiresAt, ttlSeconds: Math.max(1, Math.floor(this.ttlMs / 1000)) }
  }

  /** Synchronously validates, deletes, and returns the ticket payload (single-use atomic). */
  consume(rawTicket: string): ConsumedTicket<TPayload> | null {
    if (!TICKET_FORMAT_RE.test(rawTicket)) return null
    const hash = hashTicket(rawTicket)
    const entry = this.entries.get(hash)
    if (!entry) return null
    this.entries.delete(hash)
    if (this.now() >= entry.expiresAt) return null
    return { deviceId: entry.deviceId, payload: entry.payload }
  }

  dropDevice(deviceId: number): void {
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId === deviceId) this.entries.delete(hash)
    }
  }

  clear(): void {
    this.entries.clear()
  }

  size(): number {
    this.pruneExpired()
    return this.entries.size
  }

  private pruneExpired(): void {
    const nowMs = this.now()
    for (const [hash, entry] of this.entries) {
      if (nowMs >= entry.expiresAt) this.entries.delete(hash)
    }
  }

  private enforcePerDeviceCap(deviceId: number): void {
    let count = 0
    let oldestHash: string | null = null
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId !== deviceId) continue
      count += 1
      if (oldestHash === null) oldestHash = hash
    }
    if (count >= this.maxPerDevice && oldestHash !== null) {
      this.entries.delete(oldestHash)
    }
  }

  private enforceGlobalCap(): void {
    while (this.entries.size >= this.maxGlobal) {
      const oldest = this.entries.keys().next().value
      if (typeof oldest !== 'string') break
      this.entries.delete(oldest)
    }
  }
}
