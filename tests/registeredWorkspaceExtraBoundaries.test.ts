import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serveAuthorizedArtifactRequest } from '../daemon/artifactServe'
import { handleAttachmentPutStream } from '../daemon/attachmentHttp'
import { serveAuthorizedAttachmentRequest } from '../daemon/attachmentServe'
import { ConversationAttachmentStore } from '../daemon/attachmentStore'
import { isRegisteredDaemonConversation } from '../daemon/rpc/registeredConversation'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { createCocaSearchExtension } from '../server/pi/durable/sessionSearch'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { createArtifactStore } from '../server/services/artifactStore'
import { createNotificationStore } from '../server/session/notificationStore'
import {
  createRegisteredWorkspaceFixture,
  makeFakeResponse,
} from './helpers/registeredWorkspaceFixture'

const cleanupFns: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanupFns.length > 0) await cleanupFns.pop()?.()
})

function mkTmp(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanupFns.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeFakeReq(headers: Record<string, string> = {}) {
  // SAFETY: fake request provides only the fields accessed by attachment HTTP handlers.
  return Object.assign(new EventEmitter(), {
    headers,
    rawHeaders: Object.entries(headers).flat(),
    method: 'GET',
    destroy: vi.fn(),
  }) as unknown as IncomingMessage
}

describe('registered-workspace extra boundaries', () => {
  it('covers registered/deleted subagents, artifacts/attachments, unregistered search caller, notifications, and pre-LIMIT FTS', async () => {
    const fx = await createRegisteredWorkspaceFixture(cleanupFns)
    const { call, db, sessionIndex, searchIndex, unregArtifact, host, isActiveReg } = fx
    const regSubSpy = vi
      .spyOn(host, 'authorizeSubagentConversation')
      .mockImplementation(async (id: number) => {
        if (id === 5) return { rootConversationId: 2, ownerTaskId: 77, cwd: fx.unregDir }
        if (id === 8) return { rootConversationId: 1, ownerTaskId: 88, cwd: fx.unregDir }
        if (id === 9) return { rootConversationId: 10, ownerTaskId: 99, cwd: fx.unregDir }
        return null
      })
    const regRow = await db.get<{ workspace_path: string }>(
      'select workspace_path from sessions where durable_conversation_id = 1'
    )
    const regDir = regRow?.workspace_path ?? ''
    const now = new Date().toISOString()
    const seedDel = async () =>
      sessionIndex.upsertDurableSession({
        path: 'durable://10',
        sessionId: 'd-10',
        durableConversationId: 10,
        rootConversationId: 10,
        cwd: regDir,
        workspacePath: regDir,
        title: 'Del',
        createdAt: now,
        updatedAt: now,
      })
    await seedDel()
    await sessionIndex.markDurableSessionsDeleted(['durable://10'], now)

    expect((await call('sessions.openMeta', { conversationId: 8 })).status).toBe(200)
    expect((await call('sessions.history', { conversationId: 8 })).status).toBe(200)
    expect((await call('sessions.abort', { conversationId: 8 })).status).toBe(200)
    regSubSpy.mockClear()
    const sqRes = await call('sideQuestion.ask', {
      requestId: 'sq-reg-sub',
      question: 'q',
      conversationId: 8,
    })
    expect(sqRes.status).toBe(200)
    expect(regSubSpy).toHaveBeenCalledTimes(1)
    expect((await call('sessions.openMeta', { conversationId: 9 })).status).toBe(404)

    const sseHub = new SseHub(
      new GateRegistry(),
      Date.now,
      undefined,
      undefined,
      async () => async () => undefined
    )
    sseHub.start()
    const srv: RunningRemoteServer = await startRemoteServer({
      auth: fx.auth,
      handlers: {},
      hub: sseHub,
      authorizeConversationEvents: (id) => isRegisteredDaemonConversation(sessionIndex, host, id),
      port: 0,
      host: '127.0.0.1',
    })
    cleanupFns.push(async () => {
      sseHub.stop()
      await srv.stop()
    })
    const ac = new AbortController()
    const sse8 = await fetch(`http://127.0.0.1:${srv.port}/api/v1/events?scope=conv&conv=8`, {
      headers: { authorization: `Bearer ${fx.deviceToken}` },
      signal: ac.signal,
    })
    expect(sse8.status).toBe(200)
    ac.abort()

    expect(
      (await call('artifact.setState', { id: unregArtifact.id, state: { a: 1 } })).status
    ).toBe(404)
    expect((await call('artifact.delete', { id: unregArtifact.id })).status).toBe(404)
    const artRes = makeFakeResponse()
    await serveAuthorizedArtifactRequest(
      { artifactStore: createArtifactStore(db), isAuthorizedConversation: isActiveReg },
      unregArtifact.id,
      // SAFETY: fake response provides only members read on 404 early exit.
      artRes as unknown as ServerResponse
    )
    expect(artRes.status()).toBe(404)

    const attDir = mkTmp('coca-rw-att-')
    const attachments = new ConversationAttachmentStore({ dataDir: attDir })
    const attRes = makeFakeResponse()
    await serveAuthorizedAttachmentRequest(
      { attachmentStore: attachments, isAuthorizedConversation: isActiveReg },
      '2',
      `${'a'.repeat(16)}-f.txt`,
      makeFakeReq(),
      // SAFETY: fake response provides only members read on 404 early exit.
      attRes as unknown as ServerResponse
    )
    expect(attRes.status()).toBe(404)

    const interactive = createInteractiveDaemonHandles({
      dataDir: attDir,
      auth: fx.auth,
      sessionIndex,
      getDb: () => db,
      isControlEnabled: () => true,
    })
    cleanupFns.push(() => interactive.closeAll())
    const mint = await interactive.ticketRoutes.mintAttachmentTicket?.(1, {
      conversationId: 2,
      fileName: 'f.txt',
      mimeType: 'text/plain',
      size: 4,
    })
    expect(mint?.status).toBe(404)
    const preMinted = attachments.mintTicket(1, {
      conversationId: 2,
      fileName: 'f.txt',
      mimeType: 'text/plain',
      maxBytes: 4,
    })
    const putRes = makeFakeResponse()
    await handleAttachmentPutStream(
      {
        attachments,
        isControlEnabled: () => true,
        isDeviceActive: async () => true,
        isAuthorizedConversation: isActiveReg,
      },
      preMinted.ticket,
      makeFakeReq({ 'content-type': 'text/plain', 'content-length': '2' }),
      // SAFETY: fake response provides only members read on 404 early exit.
      putRes as unknown as ServerResponse
    )
    expect(putRes.status()).toBe(404)

    const throwTicket = attachments.mintTicket(1, {
      conversationId: 1,
      fileName: 'err.txt',
      mimeType: 'text/plain',
      maxBytes: 4,
    })
    let authCalls = 0
    const mkPut = (
      ticket: string,
      onAuth: () => Promise<boolean>,
      res = makeFakeResponse(),
      req = makeFakeReq({ 'content-type': 'text/plain', 'content-length': '2' })
    ) => ({
      res,
      req,
      run: () =>
        handleAttachmentPutStream(
          {
            attachments,
            isControlEnabled: () => true,
            isDeviceActive: async () => true,
            isAuthorizedConversation: onAuth,
          },
          ticket,
          req,
          // SAFETY: fake response provides only members read on 401/500 abort exits.
          res as unknown as ServerResponse
        ),
    })
    const errPut = mkPut(throwTicket.ticket, async () =>
      (authCalls += 1) === 2 ? Promise.reject(new Error('db closed')) : true
    )
    const errP = errPut.run()
    await new Promise((r) => setTimeout(r, 10))
    errPut.req.emit('data', Buffer.from('hi'))
    errPut.req.emit('end')
    await errP
    expect([errPut.res.status(), attachments.list(1)]).toEqual([500, []])

    let revCalls = 0
    const revTicket = attachments.mintTicket(1, {
      conversationId: 1,
      fileName: 'rev.txt',
      mimeType: 'text/plain',
      maxBytes: 4,
    })
    const revPut = mkPut(revTicket.ticket, async () =>
      (revCalls += 1) === 2 ? (attachments.dropDevice(1), true) : true
    )
    const revP = revPut.run()
    await new Promise((r) => setTimeout(r, 10))
    revPut.req.emit('data', Buffer.from('hi'))
    revPut.req.emit('end')
    await revP
    expect([revPut.res.status(), attachments.list(1)]).toEqual([401, []])

    const searchExt = createCocaSearchExtension({
      searchIndex,
      getWorkspacePath: (id) => sessionIndex.getDurableWorkspacePath(`durable://${id}`),
      isAuthorizedConversation: isActiveReg,
    })
    type ToolExec = (
      p: Record<string, unknown>,
      a: { conversationId: number },
      c: Record<string, unknown>
    ) => Promise<{ isError?: boolean }>
    const sTool = searchExt.tools?.find((t) => t.name === 'session_search')
    const rTool = searchExt.tools?.find((t) => t.name === 'session_read')
    if (!sTool || !rTool) throw new Error('missing tools')
    // SAFETY: tool registrations matched by name accept `{ conversationId }` on `api` in tests.
    const sOut = await (sTool.execute as unknown as ToolExec)(
      { query: 'needle_tok', scope: 'conversation' },
      { conversationId: 2 },
      {}
    )
    // SAFETY: tool registration matched by name accepts `{ conversationId }` on `api` in tests.
    const rOut = await (rTool.execute as unknown as ToolExec)(
      { conversationId: 2 },
      { conversationId: 2 },
      {}
    )
    expect([sOut.isError, rOut.isError]).toEqual([true, true])

    const rawNotif = createNotificationStore(db)
    const regNotif = createNotificationStore(db, { registeredWorkspacesOnly: true })
    const nReg = await rawNotif.insert({
      conversationId: 1,
      sessionPath: 'durable://1',
      kind: 'finished',
      title: 'R',
      snippet: 's',
    })
    const nUnreg = await rawNotif.insert({
      conversationId: 2,
      sessionPath: 'durable://2',
      kind: 'finished',
      title: 'U',
      snippet: 's',
    })
    expect((await regNotif.list()).map((n) => n.id)).toEqual([nReg.id])
    expect(await regNotif.unreadCount()).toBe(1)
    expect(await regNotif.markRead([nUnreg.id])).toBe(0)
    expect(await regNotif.markAllRead()).toBe(1)
    expect((await rawNotif.list()).find((n) => n.id === nUnreg.id)?.readAt).toBeNull()

    await db.run(
      `insert into session_search_fts(conversation_id, entry_id, workspace_path, role, title, content)
       values (2, 20, ?, 'user', 'S2', 'boost_tok boost_tok boost_tok boost_tok'), (1, 10, ?, 'user', 'S1', 'boost_tok')`,
      fx.unregDir,
      regDir
    )
    const fts = await call('sessions.searchFts', { query: 'boost_tok', limit: 1 })
    const hitIds = (
      fts.body as { data: { hits: Array<{ conversationId: number }> } }
    ).data.hits.map((h) => h.conversationId)
    expect(hitIds).toEqual([1])
  })
})
