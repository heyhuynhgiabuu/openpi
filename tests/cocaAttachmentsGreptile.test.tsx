// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isBlockedAttachmentFile, sanitizeAttachmentBaseName } from '../daemon/attachmentMime'
import { ConversationAttachmentStore } from '../daemon/attachmentStore'
import { ComposerAttachmentsRow } from '../src/components/composer/ComposerAttachmentsRow'
import type { ConversationAttachment } from '../src/lib/ipc/attachments'
import {
  addPendingAttachment,
  getPendingAttachments,
  getPendingOrUploadingCount,
  getUploadingAttachmentCount,
  hasPendingAttachmentsForSession,
  takePendingAttachments,
  waitAndTakePendingAttachments,
} from '../src/lib/pendingAttachments'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.unstubAllGlobals()
  takePendingAttachments(1)
  takePendingAttachments(2)
  takePendingAttachments(42)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('universal attachments Greptile hardening', () => {
  it('preserves extensions on 80-char truncation and appends canonical ext for extensionless/mismatched binary uploads', () => {
    const longPng = sanitizeAttachmentBaseName(`${'a'.repeat(100)}.png`, 'image/png')
    expect(longPng.length).toBeLessThanOrEqual(80)
    expect(longPng.endsWith('.png')).toBe(true)
    expect(sanitizeAttachmentBaseName('screenshot', 'image/png')).toBe('screenshot.png')
    expect(sanitizeAttachmentBaseName('notes.txt', 'image/png')).toBe('notes.txt.png')
    expect(sanitizeAttachmentBaseName('pic.jpeg', 'image/jpeg')).toBe('pic.jpeg')
    expect(sanitizeAttachmentBaseName('cfg.yml', 'application/yaml')).toBe('cfg.yml')
    expect(sanitizeAttachmentBaseName('plain.txt', 'text/plain')).toBe('plain.txt')
    expect(sanitizeAttachmentBaseName('fake.png', 'text/plain')).toBe('fake.png.txt')
    expect(sanitizeAttachmentBaseName('fake.png.', 'text/plain')).toBe('fake.png.txt')
    expect(sanitizeAttachmentBaseName('fake.png..', 'text/plain')).toBe('fake.png.txt')
    expect(sanitizeAttachmentBaseName('fake.pdf.', 'text/plain')).toBe('fake.pdf.txt')
    expect(sanitizeAttachmentBaseName('pic.png.', 'image/png')).toBe('pic.png')
    expect(sanitizeAttachmentBaseName('README', 'text/plain')).toBe('README')
    for (const malformed of [
      'evil.html!',
      'evil.html!.',
      'evil.html_',
      'evil.html-',
      'evil.svg_',
      'evil.exe-',
      'evil.dmg!',
      'evil.bat._',
    ]) {
      const sanitized = sanitizeAttachmentBaseName(malformed, 'text/plain')
      expect(sanitized).not.toMatch(/\.(html|svg|exe|dmg|bat)$/i)
      expect(isBlockedAttachmentFile(sanitized, 'text/plain')).toBe(false)
    }
    for (const longSpoof of [
      `${'a'.repeat(74)}.html.${'a'.repeat(16)}`,
      `${'a'.repeat(75)}.html!${'x'.repeat(15)}`,
      `${'a'.repeat(75)}.html_${'x'.repeat(11)}`,
      `${'a'.repeat(75)}.html.${'!'.repeat(20)}`,
      `${'a'.repeat(75)}.svg.${'x'.repeat(16)}`,
      `${'a'.repeat(75)}.exe!${'x'.repeat(16)}`,
      `${'a'.repeat(75)}.png.${'x'.repeat(16)}`,
    ]) {
      const sanitized = sanitizeAttachmentBaseName(longSpoof, 'text/plain')
      expect(sanitized.endsWith('.txt')).toBe(true)
      expect(sanitized.length).toBeLessThanOrEqual(80)
      expect(isBlockedAttachmentFile(sanitized, 'text/plain')).toBe(false)
    }
  })

  it('excludes .tmp- incoming files from listing/reads/quota and sweeps stale .tmp- files', () => {
    const dataDir = makeTempDir('coca-att-tmp-')
    const store = new ConversationAttachmentStore({ dataDir })
    const maxBytes = 25 * 1024 * 1024
    const r1 = store.reserveIncoming(1, 'image', maxBytes, 'image/png')
    if (!r1.ok) throw new Error('reserve failed')
    expect(path.basename(r1.tempPath).startsWith('.tmp-')).toBe(true)
    expect(r1.id.endsWith('.png')).toBe(true)

    // Write 10 MiB to tempPath (simulating partial streaming upload) — must NOT double-count quota or show in list/read.
    fs.writeFileSync(r1.tempPath, '')
    fs.truncateSync(r1.tempPath, 10 * 1024 * 1024)
    expect(store.list(1)).toEqual([])
    expect(store.resolveForRead(1, r1.id)).toBeNull()
    expect(store.resolveForRead(1, path.basename(r1.tempPath))).toBeNull()

    // With 50 MiB saved and 25 MiB reserved (10 MiB already on .tmp-), another 25 MiB reserve must succeed (50 + 25 + 25 = 100 MiB).
    const savedId = 'aaaaaaaaaaaaaaaa-saved.bin'
    const savedPath = path.join(store.conversationDir(1), savedId)
    fs.writeFileSync(savedPath, '')
    fs.truncateSync(savedPath, 50 * 1024 * 1024)
    const r2 = store.reserveIncoming(1, 'second.bin', maxBytes)
    expect(r2.ok).toBe(true)
    if (r2.ok) r2.release()

    // Active tempPath survives sweep; stale tempPath is deleted.
    const staleTmp = path.join(store.conversationDir(1), '.tmp-bbbbbbbbbbbbbbbb-stale.png')
    fs.writeFileSync(staleTmp, 'partial')
    store.sweepOrphanedAttachmentDirs(new Set([1]))
    expect(fs.existsSync(r1.tempPath)).toBe(true)
    expect(fs.existsSync(staleTmp)).toBe(false)

    // Atomic rename makes file visible with image/png MIME.
    fs.renameSync(r1.tempPath, r1.filePath)
    r1.release()
    expect(store.resolveForRead(1, r1.id)?.mimeType).toBe('image/png')
    expect(store.list(1).some((item) => item.id === r1.id && item.mimeType === 'image/png')).toBe(
      true
    )
  })

  it('tracks in-flight uploads for send gating, waits before taking pending attachments, and renders saved-file delete controls', async () => {
    let finishUpload: ((att: ConversationAttachment) => void) | undefined
    const savedItem: ConversationAttachment = {
      id: 'cccccccccccccccc-report.txt',
      conversationId: 42,
      name: 'report.txt',
      mimeType: 'text/plain',
      size: 12,
      path: '/tmp/report.txt',
      url: '/api/files/attachment/42/cccccccccccccccc-report.txt',
      createdAt: '2026-12-24T00:00:00.000Z',
    }
    const existingItem: ConversationAttachment = {
      ...savedItem,
      id: 'dddddddddddddddd-old.txt',
      name: 'old.txt',
      url: '/api/files/attachment/42/dddddddddddddddd-old.txt',
    }
    const deleteSpy = vi.fn(async () => undefined)
    let serverList: ConversationAttachment[] = [existingItem]
    vi.stubGlobal('openpi', {
      uploadConversationAttachment: vi.fn(
        () =>
          new Promise<ConversationAttachment>((resolve) => {
            finishUpload = (att) => {
              serverList = [att, ...serverList]
              resolve(att)
            }
          })
      ),
      listConversationAttachments: vi.fn(async () => serverList),
      deleteConversationAttachment: deleteSpy,
    })

    const { findByLabelText, container } = render(() => (
      <ComposerAttachmentsRow conversationId={42} />
    ))
    const deleteSavedBtn = await findByLabelText('Delete saved old.txt')
    fireEvent.click(deleteSavedBtn)
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(42, existingItem.id))

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['hello'], 'report.txt', { type: 'text/plain' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    fireEvent.change(input)

    await waitFor(() => expect(getPendingOrUploadingCount(42)).toBe(1))
    expect(hasPendingAttachmentsForSession('durable://42')).toBe(true)

    const takenPromise = waitAndTakePendingAttachments(42)
    await waitFor(() => expect(finishUpload).toBeDefined())
    finishUpload?.(savedItem)
    const taken = await takenPromise
    expect(taken.map((a) => a.id)).toEqual([savedItem.id])
    expect(getPendingOrUploadingCount(42)).toBe(0)

    // After send clears pending state, saved files remain listed with delete controls.
    addPendingAttachment(savedItem)
    flush()
    expect(takePendingAttachments(42).map((a) => a.id)).toEqual([savedItem.id])
    await findByLabelText('Delete saved report.txt')
  })

  it('ignores stale upload/refresh state and clears uploading indicator across conversation switches', async () => {
    let finishConv1Upload: ((att: ConversationAttachment) => void) | undefined
    let finishConv2List: ((items: ConversationAttachment[]) => void) | undefined
    let conv1SavedList: ConversationAttachment[] = [
      {
        id: 'dddddddddddddddd-init.txt',
        conversationId: 1,
        name: 'init.txt',
        mimeType: 'text/plain',
        size: 4,
        path: '/tmp/init.txt',
        url: '/api/files/attachment/1/dddddddddddddddd-init.txt',
        createdAt: '2026-12-24T00:00:00.000Z',
      },
    ]
    const conv2Saved: ConversationAttachment = {
      id: 'eeeeeeeeeeeeeeee-two.txt',
      conversationId: 2,
      name: 'two.txt',
      mimeType: 'text/plain',
      size: 5,
      path: '/tmp/two.txt',
      url: '/api/files/attachment/2/eeeeeeeeeeeeeeee-two.txt',
      createdAt: '2026-12-24T00:00:00.000Z',
    }
    const conv1Uploaded: ConversationAttachment = {
      ...conv2Saved,
      id: 'ffffffffffffffff-one.txt',
      conversationId: 1,
      name: 'one.txt',
      url: '/api/files/attachment/1/ffffffffffffffff-one.txt',
    }
    vi.stubGlobal('openpi', {
      uploadConversationAttachment: vi.fn(
        () =>
          new Promise<ConversationAttachment>((resolve) => {
            finishConv1Upload = (att) => {
              conv1SavedList = [...conv1SavedList, att]
              resolve(att)
            }
          })
      ),
      listConversationAttachments: vi.fn((cid: number) => {
        if (cid === 1) return Promise.resolve(conv1SavedList)
        return new Promise<ConversationAttachment[]>((resolve) => {
          finishConv2List = resolve
        })
      }),
      deleteConversationAttachment: vi.fn(async () => true),
    })
    const [cid, setCid] = createSignal(1)
    const { container, findByLabelText, queryByLabelText } = render(() => (
      <ComposerAttachmentsRow conversationId={cid()} />
    ))
    await findByLabelText('Delete saved init.txt')
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', {
      value: [new File(['a'], 'one.txt', { type: 'text/plain' })],
      configurable: true,
    })
    fireEvent.change(input)
    await waitFor(() => expect(getUploadingAttachmentCount(1)).toBe(1))
    const attachBtn = (await findByLabelText('Upload file attachment')) as HTMLButtonElement
    expect(attachBtn.disabled).toBe(true)

    setCid(2)
    flush()
    expect(queryByLabelText('Delete saved init.txt')).toBeNull()
    expect(attachBtn.disabled).toBe(false)
    await waitFor(() => expect(finishConv2List).toBeDefined())
    finishConv2List?.([conv2Saved])
    await findByLabelText('Delete saved two.txt')

    finishConv1Upload?.(conv1Uploaded)
    await waitFor(() => {
      expect(getUploadingAttachmentCount(1)).toBe(0)
      expect(getPendingAttachments(1).length).toBe(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    flush()
    expect(queryByLabelText('Delete saved one.txt')).toBeNull()
    expect(queryByLabelText('Delete saved two.txt')).toBeTruthy()
  })
})
