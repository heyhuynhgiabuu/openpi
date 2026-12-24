import { randomBytes } from 'node:crypto'

export const SSE_RING_BUFFER_MAX_ENTRIES = 2_000

export interface SseRingEntry {
  readonly seq: number
  readonly id: string
  readonly type: string
  readonly data: unknown
  readonly targetDeviceId?: number
  readonly conversationId?: number
}

export type SseReplayResult =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'resync'; readonly reason: 'invalid_cursor' | 'boot_mismatch' | 'overflow' }
  | { readonly kind: 'replay'; readonly entries: readonly SseRingEntry[] }

function parseCursor(raw: string): { bootId: string; seq: number } | null {
  const sep = raw.indexOf(':')
  if (sep <= 0 || sep === raw.length - 1) return null
  const bootId = raw.slice(0, sep)
  const seqStr = raw.slice(sep + 1)
  if (!/^[a-f0-9]{16}$/.test(bootId) || !/^\d+$/.test(seqStr)) return null
  const seq = Number(seqStr)
  if (!Number.isSafeInteger(seq) || seq < 0) return null
  return { bootId, seq }
}

/**
 * Bounded in-RAM SSE replay buffer (`bootId:seq`).
 * Deliberately never writes token deltas or control frames to SQLite WAL.
 */
export class SseRingBuffer {
  readonly bootId = randomBytes(8).toString('hex')
  private readonly maxEntries: number
  private readonly entries: SseRingEntry[] = []
  private nextSeq = 1

  constructor(maxEntries: number = SSE_RING_BUFFER_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  latestSeq(): number {
    return this.nextSeq - 1
  }

  record(params: {
    readonly type: string
    readonly data: unknown
    readonly targetDeviceId?: number
    readonly conversationId?: number
  }): SseRingEntry {
    const seq = this.nextSeq++
    const base: {
      seq: number
      id: string
      type: string
      data: unknown
      targetDeviceId?: number
      conversationId?: number
    } = {
      seq,
      id: `${this.bootId}:${seq}`,
      type: params.type,
      data: params.data,
    }
    if (params.targetDeviceId !== undefined) base.targetDeviceId = params.targetDeviceId
    if (params.conversationId !== undefined) base.conversationId = params.conversationId
    const entry: SseRingEntry = base
    this.entries.push(entry)
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries)
    }
    return entry
  }

  purgeTargetDevice(deviceId: number): void {
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i]?.targetDeviceId === deviceId) {
        this.entries.splice(i, 1)
      }
    }
  }

  replaySince(
    cursorRaw: string | null | undefined,
    deviceId: number,
    conversationId: number | null
  ): SseReplayResult {
    const trimmed = cursorRaw?.trim() ?? ''
    if (trimmed.length === 0) return { kind: 'fresh' }
    const parsed = parseCursor(trimmed)
    if (!parsed) return { kind: 'resync', reason: 'invalid_cursor' }
    if (parsed.bootId !== this.bootId) return { kind: 'resync', reason: 'boot_mismatch' }
    const latest = this.latestSeq()
    if (parsed.seq > latest) return { kind: 'resync', reason: 'invalid_cursor' }
    if (parsed.seq === latest) return { kind: 'replay', entries: [] }
    const oldest = this.entries[0]?.seq ?? latest + 1
    if (parsed.seq < oldest - 1) return { kind: 'resync', reason: 'overflow' }
    const filtered = this.entries.filter((entry) => {
      if (entry.seq <= parsed.seq) return false
      if (entry.targetDeviceId !== undefined && entry.targetDeviceId !== deviceId) return false
      if (entry.conversationId !== undefined && entry.conversationId !== conversationId) {
        return false
      }
      return true
    })
    return { kind: 'replay', entries: filtered }
  }
}
