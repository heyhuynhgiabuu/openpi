import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  ATTACHMENT_ID_RE,
  ATTACHMENT_MAX_BYTES_PER_CONV,
  ATTACHMENT_MAX_FILES_PER_CONV,
  ATTACHMENT_MAX_GLOBAL_BYTES,
  type ConversationAttachment,
} from '../src/lib/ipc/attachments'
import { assertSafeAttachmentDir, CONV_DIR_RE, sumAttachmentDirectory } from './attachmentFs'
import { inferMimeFromAttachmentName, sanitizeAttachmentBaseName } from './attachmentMime'
import { TicketStore, type MintedTicket } from './ticketStore'
import { ensureStagingDir, unlinkQuietly } from './uploadFiles'

export { CONV_DIR_RE }
export const ATTACHMENT_URL_PREFIX = '/api/files/attachment/'

export interface AttachmentTicketPayload {
  readonly conversationId: number
  readonly fileName: string
  readonly mimeType: string
  readonly maxBytes: number
}

export interface AttachmentUsage {
  files: number
  bytes: number
}

export interface AttachmentReserveResult {
  readonly ok: true
  readonly id: string
  readonly filePath: string
  readonly release: () => void
}

export interface AttachmentQuotaError {
  readonly ok: false
  readonly status: 429
  readonly error: 'attachment_quota_exceeded'
}

export function resolveAttachmentsRoot(dataDir: string): string {
  return path.join(path.resolve(dataDir), 'attachments')
}

export function resolveConversationAttachmentDir(dataDir: string, conversationId: number): string {
  return path.join(resolveAttachmentsRoot(dataDir), `conv-${conversationId}`)
}

/**
 * Persistent per-conversation attachment store under `<dataDir>/attachments/conv-<id>/<rand>-<name>`.
 * Enforces `0700` dirs, `0600` regular files opened with `O_EXCL | O_NOFOLLOW`, quotas
 * (25 MiB/file, 100 MiB & 64 files/conv, 500 MiB global), and symlink-safe orphan sweeps.
 */
export class ConversationAttachmentStore {
  readonly rootDir: string
  readonly tickets: TicketStore<AttachmentTicketPayload>
  private readonly activeUploads = new Set<{ deviceId: number; abort: () => void }>()
  private readonly pendingByConv = new Map<number, AttachmentUsage>()
  private pendingGlobal: AttachmentUsage = { files: 0, bytes: 0 }

  constructor(options: { readonly dataDir: string; readonly now?: () => number }) {
    this.rootDir = resolveAttachmentsRoot(options.dataDir)
    this.tickets = new TicketStore<AttachmentTicketPayload>({ now: options.now })
    ensureStagingDir(this.rootDir)
  }

  mintTicket(deviceId: number, payload: AttachmentTicketPayload): MintedTicket {
    return this.tickets.mint(deviceId, payload)
  }

  conversationDir(conversationId: number): string {
    return path.join(this.rootDir, `conv-${conversationId}`)
  }

  existingConversationDir(conversationId: number): string | null {
    const dir = this.conversationDir(conversationId)
    try {
      return assertSafeAttachmentDir(dir) ? dir : null
    } catch {
      return null
    }
  }

  private sumGlobal(): AttachmentUsage {
    if (!assertSafeAttachmentDir(this.rootDir)) return { files: 0, bytes: 0 }
    let files = 0
    let bytes = 0
    for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory() || !CONV_DIR_RE.test(entry.name)) continue
      const u = sumAttachmentDirectory(path.join(this.rootDir, entry.name))
      files += u.files
      bytes += u.bytes
    }
    return { files, bytes }
  }

  reserveIncoming(
    conversationId: number,
    fileName: string,
    maxBytes: number
  ): AttachmentReserveResult | AttachmentQuotaError {
    const convDir = this.conversationDir(conversationId)
    const convUsed = sumAttachmentDirectory(convDir)
    const pendingConv = this.pendingByConv.get(conversationId) ?? { files: 0, bytes: 0 }
    if (
      convUsed.files + pendingConv.files >= ATTACHMENT_MAX_FILES_PER_CONV ||
      convUsed.bytes + pendingConv.bytes + maxBytes > ATTACHMENT_MAX_BYTES_PER_CONV
    ) {
      return { ok: false, status: 429, error: 'attachment_quota_exceeded' }
    }
    const globalUsed = this.sumGlobal()
    if (globalUsed.bytes + this.pendingGlobal.bytes + maxBytes > ATTACHMENT_MAX_GLOBAL_BYTES) {
      return { ok: false, status: 429, error: 'attachment_quota_exceeded' }
    }
    ensureStagingDir(convDir)
    this.pendingByConv.set(conversationId, {
      files: pendingConv.files + 1,
      bytes: pendingConv.bytes + maxBytes,
    })
    this.pendingGlobal = {
      files: this.pendingGlobal.files + 1,
      bytes: this.pendingGlobal.bytes + maxBytes,
    }
    const id = `${randomBytes(8).toString('hex')}-${sanitizeAttachmentBaseName(fileName)}`
    const filePath = path.join(convDir, id)
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      const cur = this.pendingByConv.get(conversationId)
      if (cur) {
        const files = Math.max(0, cur.files - 1)
        const bytes = Math.max(0, cur.bytes - maxBytes)
        if (files === 0 && bytes === 0) this.pendingByConv.delete(conversationId)
        else this.pendingByConv.set(conversationId, { files, bytes })
      }
      this.pendingGlobal = {
        files: Math.max(0, this.pendingGlobal.files - 1),
        bytes: Math.max(0, this.pendingGlobal.bytes - maxBytes),
      }
    }
    return { ok: true, id, filePath, release }
  }

  toSummary(
    conversationId: number,
    id: string,
    mimeType: string,
    size: number,
    mtimeMs: number
  ): ConversationAttachment {
    return {
      id,
      conversationId,
      name: id.slice(17),
      mimeType,
      size,
      path: path.join(this.conversationDir(conversationId), id),
      url: `${ATTACHMENT_URL_PREFIX}${conversationId}/${id}`,
      createdAt: new Date(mtimeMs).toISOString(),
    }
  }

  list(conversationId: number): ConversationAttachment[] {
    const dir = this.existingConversationDir(conversationId)
    if (!dir) return []
    const items: ConversationAttachment[] = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isFile() || !ATTACHMENT_ID_RE.test(entry.name)) continue
      try {
        const st = fs.lstatSync(path.join(dir, entry.name))
        if (st.isSymbolicLink() || !st.isFile()) continue
        items.push(
          this.toSummary(
            conversationId,
            entry.name,
            inferMimeFromAttachmentName(entry.name),
            st.size,
            st.mtimeMs
          )
        )
      } catch {
        // Skip concurrently deleted entry.
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  resolveForRead(
    conversationId: number,
    id: string
  ): { filePath: string; mimeType: string } | null {
    if (!ATTACHMENT_ID_RE.test(id)) return null
    const dir = this.existingConversationDir(conversationId)
    if (!dir) return null
    const filePath = path.join(dir, id)
    try {
      const st = fs.lstatSync(filePath)
      if (st.isSymbolicLink() || !st.isFile()) return null
      return { filePath, mimeType: inferMimeFromAttachmentName(id) }
    } catch {
      return null
    }
  }

  delete(conversationId: number, id: string): boolean {
    if (!ATTACHMENT_ID_RE.test(id)) return false
    const dir = this.existingConversationDir(conversationId)
    if (!dir) return false
    const filePath = path.join(dir, id)
    try {
      const st = fs.lstatSync(filePath)
      if (st.isSymbolicLink() || !st.isFile()) return false
      fs.unlinkSync(filePath)
      return true
    } catch {
      return false
    }
  }

  removeConversationDir(conversationId: number): void {
    const dir = this.conversationDir(conversationId)
    try {
      const st = fs.lstatSync(dir)
      if (st.isSymbolicLink()) return
      if (st.isDirectory()) fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Missing or inaccessible.
    }
  }

  sweepOrphanedAttachmentDirs(activeConvIds: ReadonlySet<number>): number {
    if (!assertSafeAttachmentDir(this.rootDir)) return 0
    let removed = 0
    for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      const match = CONV_DIR_RE.exec(entry.name)
      if (!match) continue
      const convId = Number(match[1])
      if (activeConvIds.has(convId)) continue
      try {
        fs.rmSync(path.join(this.rootDir, entry.name), { recursive: true, force: true })
        removed += 1
      } catch {
        // Best-effort orphan cleanup outside SQLite transaction.
      }
    }
    return removed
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
  }

  closeAll(): void {
    this.tickets.clear()
    for (const handle of [...this.activeUploads]) {
      this.activeUploads.delete(handle)
      handle.abort()
    }
  }

  unlinkQuietly(filePath: string): void {
    unlinkQuietly(filePath)
  }
}
