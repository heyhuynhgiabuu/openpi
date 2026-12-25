import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  inferMimeFromAttachmentName,
  isBlockedAttachmentFile,
  isExecutableMagic,
  sanitizeAttachmentBaseName,
  validateAttachmentContent,
} from '../daemon/attachmentMime'
import { resolveUploadAttachmentMime } from '../src/lib/daemon/webCocaAttachments'
import { serveAuthorizedAttachmentRequest } from '../daemon/attachmentServe'
import { ConversationAttachmentStore } from '../daemon/attachmentStore'
import { FileSessionStore } from '../daemon/fileSession'
import { handleAttachmentPutStream } from '../daemon/attachmentHttp'
import { buildAttachmentRpcMethods } from '../daemon/rpc/attachmentMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { formatAttachedFilesPromptBlock } from '../src/lib/ipc/attachments'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer } from '../server/remote/server'
import { clearHardProtectedRoots } from '../server/services/protectedPaths'
import { openUnifiedDatabase } from '../server/services/unifiedDb'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('coca universal per-conversation attachments', () => {
  it('blocks executables, HTML/SVG, NUL/invalid UTF-8, sanitizes names, and formats prompt XML safely', () => {
    expect(isBlockedAttachmentFile('evil.exe', 'application/octet-stream')).toBe(true)
    expect(isBlockedAttachmentFile('page.html.', 'text/plain')).toBe(true)
    expect(isBlockedAttachmentFile('page.html', 'text/html')).toBe(true)
    expect(isBlockedAttachmentFile('vec.svg', 'image/svg+xml')).toBe(true)
    expect(isBlockedAttachmentFile('notes.md', 'text/markdown')).toBe(false)
    expect(isBlockedAttachmentFile('report.pdf', 'application/pdf')).toBe(false)
    expect(resolveUploadAttachmentMime('notes.md', '')).toBe('text/markdown')
    expect(resolveUploadAttachmentMime('.md', '')).toBe('application/octet-stream')
    expect(resolveUploadAttachmentMime('config.yaml', '')).toBe('application/yaml')
    expect(resolveUploadAttachmentMime('blob.unknown', '')).toBe('application/octet-stream')
    expect(inferMimeFromAttachmentName('aaaaaaaaaaaaaaaa-data.tsv')).toBe(
      'text/tab-separated-values'
    )
    for (const magic of [
      [0xfe, 0xed, 0xfa, 0xce],
      [0xce, 0xfa, 0xed, 0xfe],
      [0xfe, 0xed, 0xfa, 0xcf],
      [0xcf, 0xfa, 0xed, 0xfe],
      [0xca, 0xfe, 0xba, 0xbe],
    ]) {
      expect(isExecutableMagic(Uint8Array.from(magic))).toBe(true)
    }
    expect(
      validateAttachmentContent('text/plain', Buffer.from('<?xml version="1.0"?><svg></svg>'))
    ).toBe(false)
    expect(
      validateAttachmentContent(
        'text/plain',
        Buffer.from('<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="x"?><svg></svg>')
      )
    ).toBe(false)
    expect(
      validateAttachmentContent('application/pdf', Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]))
    ).toBe(false) // ELF
    expect(validateAttachmentContent('text/plain', Buffer.from('<!doctype html><h1>x</h1>'))).toBe(
      false
    )
    expect(validateAttachmentContent('text/plain', Uint8Array.from([0x61, 0x00, 0x62]))).toBe(false)
    expect(validateAttachmentContent('text/plain', Uint8Array.from([0xff, 0xfe]))).toBe(false)
    expect(validateAttachmentContent('text/plain', Buffer.from('hello world'))).toBe(true)
    expect(validateAttachmentContent('application/pdf', Buffer.from('%PDF-1.7\n'))).toBe(true)
    expect(sanitizeAttachmentBaseName('../../etc/passwd')).toBe('passwd')
    const xml = formatAttachedFilesPromptBlock([
      { path: '/a/"b', name: 'x<y>.txt', mimeType: 'text/plain', size: 5 },
    ])
    expect(xml).toContain('path="/a/&quot;b"')
    expect(xml).toContain('name="x&lt;y&gt;.txt"')
  })

  it('streams HTTP upload, serves Range 206 inline media and attachment non-media with strict CSP, enforces auth, and sweeps orphans', async () => {
    const dir = makeTempDir('coca-att-http-')
    const dataDir = path.join(dir, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const db = await openUnifiedDatabase(path.join(dir, 'coca.sqlite'))
    const devices = await RemoteDeviceStore.open(db.db)
    const auth = new RemoteAuth(devices)
    const fileSessions = new FileSessionStore()
    const pair = auth.beginPairing()
    const paired = await auth.pair(pair.code, 'web', '127.0.0.1')
    if (!paired.ok) throw new Error('pair failed')

    const store = new ConversationAttachmentStore({ dataDir })
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildAttachmentRpcMethods({
          attachmentStore: store,
          isAuthorizedConversation: (id) => id === 1,
        })
      ),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })
    const server = await startRemoteServer({
      auth,
      handlers: {},
      port: 0,
      rpc,
      fileRoutes: {
        fileSessions,
        isDeviceActive: async () => true,
        serveFile: async (_req, res) => {
          res.writeHead(404)
          res.end()
        },
        serveAttachment: (convIdParam, idParam, req, res) =>
          serveAuthorizedAttachmentRequest(
            {
              attachmentStore: store,
              isAuthorizedConversation: (id) => id === 1,
            },
            convIdParam,
            idParam,
            req,
            res
          ),
      },
      ticketRoutes: {
        mintPtyTicket: async () => ({ status: 501, body: {} }),
        mintUploadTicket: async () => ({ status: 501, body: {} }),
        handleUploadPut: async () => undefined,
        mintAttachmentTicket: async (deviceId, body) => {
          const b = body as {
            conversationId: number
            fileName: string
            mimeType: string
            size: number
          }
          if (isBlockedAttachmentFile(b.fileName, b.mimeType)) {
            return { status: 415, body: { error: 'unsupported_media_type' } }
          }
          const minted = store.mintTicket(deviceId, {
            conversationId: b.conversationId,
            fileName: b.fileName,
            mimeType: b.mimeType,
            maxBytes: b.size,
          })
          return { status: 200, body: { ok: true, ...minted } }
        },
        handleAttachmentPut: (ticket, req, res) =>
          handleAttachmentPutStream(
            {
              attachments: store,
              isControlEnabled: () => true,
              isDeviceActive: async () => true,
              isAuthorizedConversation: (id) => id === 1,
            },
            ticket,
            req,
            res
          ),
      },
    })
    try {
      const origin = `http://127.0.0.1:${server.port}`
      const headers = {
        authorization: `Bearer ${paired.deviceToken}`,
        origin,
        'content-type': 'application/json',
      }
      // HTML rejected with 415.
      expect(
        (
          await fetch(`${origin}/api/attachments/ticket`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              conversationId: 1,
              fileName: 'bad.html',
              mimeType: 'text/html',
              size: 10,
            }),
          })
        ).status
      ).toBe(415)

      // Upload PDF (inline media -> Range 206 supported).
      const pdfBytes = Buffer.from('%PDF-1.7\n0123456789abcdef')
      const pdfTicket = (await (
        await fetch(`${origin}/api/attachments/ticket`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            conversationId: 1,
            fileName: 'doc.pdf',
            mimeType: 'application/pdf',
            size: pdfBytes.length,
          }),
        })
      ).json()) as { ticket: string }
      const pdfPut = (await (
        await fetch(`${origin}/api/attachments/${pdfTicket.ticket}`, {
          method: 'PUT',
          headers: { origin, 'content-type': 'application/pdf' },
          body: pdfBytes,
        })
      ).json()) as { ok: true; attachment: { id: string; url: string } }
      expect(pdfPut.ok).toBe(true)

      const cookie = `coca_file_session=${fileSessions.mint(paired.device.id).token}`
      // Unauthenticated GET fails 401.
      expect((await fetch(`${origin}${pdfPut.attachment.url}`)).status).toBe(401)
      // Range 206 on PDF succeeds with strict CSP.
      const rangeRes = await fetch(`${origin}${pdfPut.attachment.url}`, {
        headers: { cookie, range: 'bytes=0-4' },
      })
      expect(rangeRes.status).toBe(206)
      expect(rangeRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
      expect(rangeRes.headers.get('content-disposition')).toContain('inline')
      expect(await rangeRes.text()).toBe('%PDF-')

      // Upload text file -> served as Content-Disposition: attachment.
      const txtBytes = Buffer.from('plain data')
      const txtTicket = (await (
        await fetch(`${origin}/api/attachments/ticket`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            conversationId: 1,
            fileName: 'notes.txt',
            mimeType: 'text/plain',
            size: txtBytes.length,
          }),
        })
      ).json()) as { ticket: string }
      const txtPut = (await (
        await fetch(`${origin}/api/attachments/${txtTicket.ticket}`, {
          method: 'PUT',
          headers: { origin, 'content-type': 'text/plain' },
          body: txtBytes,
        })
      ).json()) as { attachment: { id: string; url: string } }
      const txtRes = await fetch(`${origin}${txtPut.attachment.url}`, { headers: { cookie } })
      expect(txtRes.status).toBe(200)
      expect(txtRes.headers.get('content-disposition')).toContain('attachment')
      expect(txtRes.headers.get('x-content-type-options')).toBe('nosniff')

      // >4096-byte UTF-8 upload with multi-byte 'é' straddling byte offset 4096 MUST succeed.
      const utf8Bytes = Buffer.from(`${'a'.repeat(4095)}é${'b'.repeat(100)}`, 'utf8')
      const mdTicket = (await (
        await fetch(`${origin}/api/attachments/ticket`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            conversationId: 1,
            fileName: 'long.md',
            mimeType: 'text/markdown',
            size: utf8Bytes.length,
          }),
        })
      ).json()) as { ticket: string }
      const mdPutRes = await fetch(`${origin}/api/attachments/${mdTicket.ticket}`, {
        method: 'PUT',
        headers: { origin, 'content-type': 'text/markdown' },
        body: utf8Bytes,
      })
      expect(mdPutRes.status).toBe(200)

      // Orphan sweep removes conv-99 while keeping conv-1 (and ignores symlinks).
      fs.mkdirSync(store.conversationDir(99), { recursive: true })
      const external = makeTempDir('coca-att-ext-')
      fs.symlinkSync(external, store.conversationDir(100))
      expect(store.sweepOrphanedAttachmentDirs(new Set([1]))).toBe(1)
      expect(fs.existsSync(store.conversationDir(99))).toBe(false)
      expect(fs.existsSync(external)).toBe(true)
      expect(store.list(1)).toHaveLength(3)

      // Direct conversation removal (wired into sessions.delete) removes conv-1 cleanly.
      store.removeConversationDir(1)
      expect(fs.existsSync(store.conversationDir(1))).toBe(false)
    } finally {
      await server.stop()
      await db.close()
    }
  })
})
