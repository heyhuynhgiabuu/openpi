import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleAttachmentPutStream } from '../daemon/attachmentHttp'
import { ConversationAttachmentStore } from '../daemon/attachmentStore'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import type { RemoteAuth } from '../server/remote/auth'
import { handleEventsRoute } from '../server/remote/serverEvents'
import type { SseHub } from '../server/remote/sse'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

function makeFakeRes() {
  let status = 0
  const end = vi.fn()
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    destroyed: false,
    writableEnded: false,
    writeHead(code: number) {
      status = code
      this.headersSent = true
    },
    write: vi.fn(() => true),
    end,
  })
  return { res: res as unknown as ServerResponse, status: () => status, end }
}

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1a R3 HTTP, SSE, and ticket edge regressions', () => {
  it('handles attachmentHttp revoke after finished=true without double-ending', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-att-')))
    tempDirs.push(root)
    const attachments = new ConversationAttachmentStore({ dataDir: root })
    const { ticket } = attachments.mintTicket(5, {
      conversationId: 1,
      fileName: 'note.txt',
      mimeType: 'text/plain',
      maxBytes: 128,
    })
    const req = Object.assign(new EventEmitter(), {
      headers: { 'content-type': 'text/plain' },
      rawHeaders: ['content-type', 'text/plain'],
      destroy: vi.fn(),
    })
    const fakeRes = makeFakeRes()
    let releaseAccess!: () => void
    let calls = 0
    const put = handleAttachmentPutStream(
      {
        attachments,
        isControlEnabled: () => true,
        isDeviceActive: async () => {
          calls += 1
          if (calls === 2) await new Promise<void>((r) => (releaseAccess = r))
          return true
        },
        isAuthorizedConversation: () => true,
      },
      ticket,
      req as unknown as IncomingMessage,
      fakeRes.res
    )
    await vi.waitFor(() => expect(req.listenerCount('data')).toBeGreaterThan(0))
    req.emit('data', Buffer.from('hello'))
    req.emit('end')
    await vi.waitFor(() => expect(calls).toBe(2))
    attachments.dropDevice(5)
    releaseAccess()
    await put
    expect(fakeRes.status()).toBe(401)
    expect(fakeRes.end).toHaveBeenCalledTimes(1)
  })

  it('re-checks isDeviceActive after authorizeConversationEvents in serverEvents', async () => {
    const attachConversation = vi.fn()
    const attachMultiplexed = vi.fn()
    const hub = { attachConversation, attachMultiplexed } as unknown as SseHub
    for (const handler of ['conversation-events', 'events-v1'] as const) {
      let active = true
      const out = makeFakeRes()
      await handleEventsRoute({
        handler,
        convIdParam: '1',
        deviceId: 5,
        isDeviceActive: async () => active,
        hub,
        authorizeConversationEvents: async () => {
          active = false
          return true
        },
        request: { url: '/api/v1/events?conv=1', headers: {} } as IncomingMessage,
        response: out.res,
      })
      expect(out.status()).toBe(401)
    }
    expect(attachConversation).not.toHaveBeenCalled()
    expect(attachMultiplexed).not.toHaveBeenCalled()
  })

  it('uses a single getDeviceRole lookup and re-checks controlEnabled on ticket mints', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-tkt-')))
    const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-ws-')))
    tempDirs.push(root, ws)
    activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    const sessionIndex = await SessionIndexStore.open(activeDb.db)
    await sessionIndex.upsertWorkspace(ws)
    const getDeviceRole = vi.fn<() => Promise<'owner' | 'operator' | 'viewer' | null>>(
      async () => 'viewer'
    )
    const isDeviceActive = vi.fn(async () => true)
    let controlEnabled = true
    const handles = createInteractiveDaemonHandles({
      dataDir: root,
      auth: { getDeviceRole, isDeviceActive } as unknown as RemoteAuth,
      sessionIndex,
      getDb: () => activeDb?.db,
      isControlEnabled: () => controlEnabled,
    })
    expect(await handles.ticketRoutes.mintPtyTicket(5, { cwd: ws, cols: 80, rows: 24 })).toEqual({
      status: 403,
      body: { error: 'insufficient_role' },
    })
    getDeviceRole.mockResolvedValueOnce(null)
    expect(await handles.ticketRoutes.mintPtyTicket(5, { cwd: ws, cols: 80, rows: 24 })).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
    getDeviceRole.mockImplementationOnce(async () => {
      controlEnabled = false
      return 'owner'
    })
    expect(
      await handles.ticketRoutes.mintUploadTicket(5, {
        cwd: ws,
        fileName: 'a.png',
        mimeType: 'image/png',
        size: 16,
      })
    ).toEqual({ status: 403, body: { error: 'control_disabled' } })
    expect(isDeviceActive).not.toHaveBeenCalled()
    expect(getDeviceRole).toHaveBeenCalledTimes(3)
    handles.closeAll()
  })
})
