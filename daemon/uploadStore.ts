import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MAX_IMAGE_FILE_BYTES } from '../src/lib/attachedImages'
import type { PromptImage } from '../src/lib/ipc'
import { TicketStore, type MintedTicket } from './ticketStore'
import {
  clearDirectoryEntries,
  detectImageMagicMime,
  ensureStagingDir,
  unlinkQuietly,
} from './uploadFiles'

export { detectImageMagicMime, unlinkQuietly }

export const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{16,128}$/
export const DEFAULT_UPLOAD_TTL_MS = 15 * 60_000
export const MAX_STAGED_FILES_PER_DEVICE = 16
export const MAX_STAGED_BYTES_PER_DEVICE = 32 * 1024 * 1024
export const MAX_GLOBAL_STAGED_FILES = 64
export const MAX_GLOBAL_STAGED_BYTES = 128 * 1024 * 1024

export interface UploadTicketPayload {
  readonly cwd: string
  readonly rootCwd: string
  readonly mimeType: PromptImage['mimeType']
  readonly maxBytes: number
}

export interface StagedUpload {
  readonly id: string
  readonly deviceId: number
  readonly rootCwd: string
  readonly mimeType: PromptImage['mimeType']
  readonly size: number
  readonly filePath: string
  readonly expiresAt: number
  inFlight: boolean
}

export type UploadReserveResult =
  | { ok: true; filePath: string; release: () => void }
  | { ok: false; status: 429; error: string }

export type UploadResolveResult =
  | { ok: true; images: PromptImage[]; commit: () => void; release: () => void }
  | { ok: false; status: 403 | 404 | 409 | 413; error: string }

export interface UploadStoreOptions {
  readonly dataDir: string
  readonly now?: () => number
  readonly ttlMs?: number
}

/**
 * Manages short-lived single-use image upload tickets and staged temp files under
 * `<dataDir>/uploads` (0700 dir, 0600 regular files opened with O_EXCL|O_NOFOLLOW).
 */
export class DaemonUploadStore {
  readonly stagingDir: string
  readonly tickets: TicketStore<UploadTicketPayload>
  private readonly staged = new Map<string, StagedUpload>()
  private readonly activeUploads = new Set<{ deviceId: number; abort: () => void }>()
  private readonly pendingByDevice = new Map<number, { files: number; bytes: number }>()
  private pendingGlobal = { files: 0, bytes: 0 }
  private readonly now: () => number
  private readonly ttlMs: number

  constructor(options: UploadStoreOptions) {
    this.stagingDir = path.join(path.resolve(options.dataDir), 'uploads')
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? DEFAULT_UPLOAD_TTL_MS
    this.tickets = new TicketStore<UploadTicketPayload>({ now: this.now })
    ensureStagingDir(this.stagingDir)
    clearDirectoryEntries(this.stagingDir)
  }

  mintTicket(deviceId: number, payload: UploadTicketPayload): MintedTicket {
    return this.tickets.mint(deviceId, payload)
  }

  reserveIncoming(deviceId: number, maxBytes: number): UploadReserveResult {
    this.pruneExpired()
    const stats = this.sumStaged(deviceId)
    const pending = this.pendingByDevice.get(deviceId) ?? { files: 0, bytes: 0 }
    if (
      stats.files + pending.files >= MAX_STAGED_FILES_PER_DEVICE ||
      stats.bytes + pending.bytes + maxBytes > MAX_STAGED_BYTES_PER_DEVICE
    ) {
      return { ok: false, status: 429, error: 'upload_quota_exceeded' }
    }
    const global = this.sumStaged(null)
    if (
      global.files + this.pendingGlobal.files >= MAX_GLOBAL_STAGED_FILES ||
      global.bytes + this.pendingGlobal.bytes + maxBytes > MAX_GLOBAL_STAGED_BYTES
    ) {
      return { ok: false, status: 429, error: 'upload_quota_exceeded' }
    }
    this.pendingByDevice.set(deviceId, {
      files: pending.files + 1,
      bytes: pending.bytes + maxBytes,
    })
    this.pendingGlobal = {
      files: this.pendingGlobal.files + 1,
      bytes: this.pendingGlobal.bytes + maxBytes,
    }
    let released = false
    const filePath = path.join(this.stagingDir, randomUUID())
    const release = (): void => {
      if (released) return
      released = true
      const cur = this.pendingByDevice.get(deviceId)
      if (cur) {
        const files = Math.max(0, cur.files - 1)
        const bytes = Math.max(0, cur.bytes - maxBytes)
        if (files === 0 && bytes === 0) this.pendingByDevice.delete(deviceId)
        else this.pendingByDevice.set(deviceId, { files, bytes })
      }
      this.pendingGlobal = {
        files: Math.max(0, this.pendingGlobal.files - 1),
        bytes: Math.max(0, this.pendingGlobal.bytes - maxBytes),
      }
    }
    return { ok: true, filePath, release }
  }

  commitStaged(input: {
    deviceId: number
    rootCwd: string
    mimeType: PromptImage['mimeType']
    size: number
    filePath: string
  }): StagedUpload {
    const id = randomBytes(24).toString('base64url')
    const entry: StagedUpload = {
      id,
      deviceId: input.deviceId,
      rootCwd: input.rootCwd,
      mimeType: input.mimeType,
      size: input.size,
      filePath: input.filePath,
      expiresAt: this.now() + this.ttlMs,
      inFlight: false,
    }
    this.staged.set(id, entry)
    return entry
  }

  acquireForPrompt(
    uploadIds: readonly string[],
    deviceId: number,
    workspacePath: string | null
  ): UploadResolveResult {
    this.pruneExpired()
    const locked: StagedUpload[] = []
    for (const id of uploadIds) {
      if (!UPLOAD_ID_RE.test(id)) return { ok: false, status: 404, error: 'upload_not_found' }
      const entry = this.staged.get(id)
      if (!entry) return { ok: false, status: 404, error: 'upload_not_found' }
      if (
        entry.deviceId !== deviceId ||
        workspacePath === null ||
        entry.rootCwd !== workspacePath
      ) {
        return { ok: false, status: 403, error: 'upload_forbidden' }
      }
      if (entry.inFlight) return { ok: false, status: 409, error: 'upload_in_use' }
      locked.push(entry)
    }
    for (const entry of locked) entry.inFlight = true

    const release = (): void => {
      for (const entry of locked) entry.inFlight = false
    }
    const commit = (): void => {
      for (const entry of locked) {
        this.staged.delete(entry.id)
        unlinkQuietly(entry.filePath)
      }
    }

    const images: PromptImage[] = []
    try {
      for (const entry of locked) {
        const fd = fs.openSync(
          entry.filePath,
          fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
        )
        try {
          const stat = fs.fstatSync(fd)
          if (!stat.isFile()) {
            release()
            return { ok: false, status: 404, error: 'upload_not_found' }
          }
          if (stat.size <= 0 || stat.size > MAX_IMAGE_FILE_BYTES) {
            release()
            return { ok: false, status: 413, error: 'upload_too_large' }
          }
          const bytes = fs.readFileSync(fd)
          images.push({ data: bytes.toString('base64'), mimeType: entry.mimeType })
        } finally {
          fs.closeSync(fd)
        }
      }
    } catch {
      release()
      return { ok: false, status: 404, error: 'upload_not_found' }
    }
    return { ok: true, images, commit, release }
  }

  registerActiveUpload(deviceId: number, abort: () => void): () => void {
    const handle = { deviceId, abort }
    this.activeUploads.add(handle)
    return () => {
      this.activeUploads.delete(handle)
    }
  }

  dropDevice(deviceId: number): void {
    this.tickets.dropDevice(deviceId)
    for (const handle of [...this.activeUploads]) {
      if (handle.deviceId !== deviceId) continue
      this.activeUploads.delete(handle)
      handle.abort()
    }
    for (const [id, entry] of this.staged) {
      if (entry.deviceId !== deviceId) continue
      this.staged.delete(id)
      unlinkQuietly(entry.filePath)
    }
  }

  clear(): void {
    this.tickets.clear()
    for (const handle of [...this.activeUploads]) {
      this.activeUploads.delete(handle)
      handle.abort()
    }
    for (const entry of this.staged.values()) unlinkQuietly(entry.filePath)
    this.staged.clear()
    this.pendingByDevice.clear()
    this.pendingGlobal = { files: 0, bytes: 0 }
    clearDirectoryEntries(this.stagingDir)
  }

  private pruneExpired(): void {
    const nowMs = this.now()
    for (const [id, entry] of this.staged) {
      if (!entry.inFlight && nowMs >= entry.expiresAt) {
        this.staged.delete(id)
        unlinkQuietly(entry.filePath)
      }
    }
  }

  private sumStaged(deviceId: number | null): { files: number; bytes: number } {
    let files = 0
    let bytes = 0
    for (const entry of this.staged.values()) {
      if (deviceId !== null && entry.deviceId !== deviceId) continue
      files += 1
      bytes += entry.size
    }
    return { files, bytes }
  }
}
