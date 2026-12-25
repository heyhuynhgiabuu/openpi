import { afterEach, describe, expect, it } from 'vitest'
import { createSessionExportHandler } from '../daemon/fileExport'
import {
  isAuthorizedLocalAttachmentSession,
  isAuthorizedWritableSession,
} from '../daemon/remoteWiring'
import { isRegisteredDaemonConversation } from '../daemon/rpc/registeredConversation'
import { createCocaSearchExtension } from '../server/pi/durable/sessionSearch'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { createDaemonClient } from '../src/lib/daemon/daemonClient'
import { resetRuntimeCapabilities } from '../src/lib/daemon/runtimeCapabilities'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'
import { ACTIVE_SESSION_STORAGE_KEY } from '../src/lib/daemon/webOpenPiState'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import {
  createRegisteredWorkspaceFixture,
  makeFakeResponse,
} from './helpers/registeredWorkspaceFixture'

const cleanupFns: Array<() => Promise<void> | void> = []
afterEach(async () => {
  resetRuntimeCapabilities()
  sessionStorage.clear()
  while (cleanupFns.length > 0) await cleanupFns.pop()?.()
})

describe('registered-workspace boundary enforcement', () => {
  it('omits/rejects unregistered sessions (incl. subagents) across all daemon RPCs, SSE, export, and coca.search', async () => {
    const fx = await createRegisteredWorkspaceFixture(cleanupFns)
    const { call, sessionIndex, host, unregDir, unregArtifact, searchIndex, isActiveReg } = fx

    const listed = await call('sessions.list', { registeredWorkspacesOnly: false })
    expect(listed.status).toBe(200)
    const paths = (listed.body as { data: Array<{ path: string }> }).data.map((r) => r.path)
    expect(paths.sort()).toEqual(['durable://1', 'durable://6', 'durable://7'])

    const archived = await call('sessions.listArchived')
    expect((archived.body as { data: Array<{ path: string }> }).data.map((r) => r.path)).toEqual([
      'durable://4',
    ])

    const deniedCalls: Array<[string, Record<string, unknown>]> = [
      ['sessions.openMeta', { conversationId: 2 }],
      ['sessions.openMeta', { conversationId: 2, requireActive: true }],
      ['sessions.openMeta', { conversationId: 5 }],
      ['sessions.history', { conversationId: 2 }],
      ['sessions.history', { conversationId: 5 }],
      ['sessions.loadOlder', { conversationId: 2, beforeEntryId: 1 }],
      ['sessions.tree', { conversationId: 2 }],
      ['sessions.trajectory', { conversationId: 2 }],
      ['sessions.stats', { conversationId: 2 }],
      ['sessions.rename', { conversationId: 2, name: 'x' }],
      ['sessions.prompt', { conversationId: 2, text: 'hi', requestId: 'r1' }],
      [
        'sessions.prompt',
        {
          conversationId: 2,
          text: 'hi',
          requestId: 'r2',
          uploadIds: ['0123456789abcdef0123456789abcdef'],
        },
      ],
      ['sessions.steer', { conversationId: 2, text: 'hi', requestId: 'r3' }],
      ['sessions.followUp', { conversationId: 2, text: 'hi', requestId: 'r4' }],
      ['sessions.abort', { conversationId: 2 }],
      ['sessions.abort', { conversationId: 5 }],
      ['sessions.abortSubmission', { conversationId: 2, submissionId: 1 }],
      ['sessions.setModel', { conversationId: 2, provider: 'p', modelId: 'm' }],
      ['sessions.setThinking', { conversationId: 2, level: 'low' }],
      ['sessions.setOrchestrator', { conversationId: 2, enabled: false }],
      ['sessions.compact', { conversationId: 2 }],
      ['sessions.fork', { conversationId: 2 }],
      ['sessions.navigateTree', { conversationId: 2, entryId: 'e1' }],
      ['sessions.archive', { paths: ['durable://2'] }],
      ['sessions.unarchive', { paths: ['durable://3'] }],
      ['sessions.delete', { paths: ['durable://2'] }],
      ['subagents.stop', { parentConversationId: 2, name: 'w' }],
      [
        'subagents.sendMessage',
        { parentConversationId: 2, childConversationId: 5, message: 'hi', mode: 'steer' },
      ],
      ['permissions.getConversation', { conversationId: 2 }],
      ['permissions.setConversationMode', { conversationId: 2, mode: 'strict' }],
      ['attachments.list', { conversationId: 2 }],
      ['attachments.delete', { conversationId: 2, id: 'a'.repeat(16) + '-file.txt' }],
      ['artifact.list', { conversationId: 2 }],
      ['artifact.get', { id: unregArtifact.id }],
      ['agentReview.list', { cwd: unregDir, conversationId: 2 }],
      ['sideQuestion.ask', { requestId: 'sq1', question: 'q', conversationId: 2 }],
      ['sideQuestion.ask', { requestId: 'sq2', question: 'q', conversationId: 5 }],
    ]
    for (const [method, params] of deniedCalls) {
      const res = await call(method, params)
      expect([403, 404], `${method} ${JSON.stringify(params)}`).toContain(res.status)
    }
    expect(fx.hostCalls).toEqual([])

    const fts = await call('sessions.searchFts', { query: 'needle_tok' })
    const hitIds = (
      fts.body as { data: { hits: Array<{ conversationId: number }> } }
    ).data.hits.map((h) => h.conversationId)
    expect(hitIds).toEqual([1])

    const exportHandler = createSessionExportHandler({
      agentDir: fx.agentDir,
      isAuthorizedWritableSession: isActiveReg,
      exportConversation: async () => undefined,
    })
    const fakeRes = makeFakeResponse()
    // SAFETY: fake response provides only the members invoked on early 403 rejection.
    await exportHandler('2', 1, fakeRes as unknown as Parameters<typeof exportHandler>[2])
    expect(fakeRes.status()).toBe(403)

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
    const authHdr = { authorization: `Bearer ${fx.deviceToken}` }
    const sse2 = await fetch(`http://127.0.0.1:${srv.port}/api/v1/events?scope=conv&conv=2`, {
      headers: authHdr,
    })
    const sse5 = await fetch(`http://127.0.0.1:${srv.port}/api/v1/events?scope=conv&conv=5`, {
      headers: authHdr,
    })
    expect([sse2.status, sse5.status]).toEqual([404, 404])

    const searchExt = createCocaSearchExtension({
      searchIndex,
      getWorkspacePath: (id) => sessionIndex.getDurableWorkspacePath(`durable://${id}`),
      isAuthorizedConversation: isActiveReg,
    })
    const searchTool = searchExt.tools?.find((t) => t.name === 'session_search')
    const readTool = searchExt.tools?.find((t) => t.name === 'session_read')
    if (!searchTool || !readTool) throw new Error('missing search tools')
    type ToolExec = (
      p: Record<string, unknown>,
      a: { conversationId: number },
      c: Record<string, unknown>
    ) => Promise<{ output: Array<{ text: string }>; isError?: boolean }>
    // SAFETY: tool registrations matched by name accept `{ conversationId }` on `api` in tests.
    const searchOut = await (searchTool.execute as unknown as ToolExec)(
      { query: 'needle_tok', scope: 'workspace' },
      { conversationId: 1 },
      {}
    )
    expect(searchOut.output[0]?.text).not.toContain('conv:2')
    // SAFETY: tool registration matched by name accepts `{ conversationId }` on `api` in tests.
    const readOut = await (readTool.execute as unknown as ToolExec)(
      { conversationId: 2 },
      { conversationId: 1 },
      {}
    )
    expect(readOut.isError).toBe(true)
    expect(await isAuthorizedWritableSession(sessionIndex, 2)).toBe(false)
    expect(await isAuthorizedLocalAttachmentSession(sessionIndex, 7)).toBe(false)

    // Stale sessionStorage savedId pointing to unregistered conv 2 falls back cleanly.
    sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, 'durable://2')
    const client = createDaemonClient({
      baseUrl: 'http://127.0.0.1:8788',
      getToken: () => 'tok',
      fetchImpl: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.toString())
        if (url.pathname === '/api/capabilities') {
          return new Response(JSON.stringify({ controlEnabled: true, hasActiveSession: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.pathname === '/api/files/session') {
          return new Response(JSON.stringify({ ok: true, ttlSeconds: 1800 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        const method = decodeURIComponent(url.pathname.slice('/api/rpc/'.length))
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        const res = await call(method, body)
        return new Response(JSON.stringify(res.body), {
          status: res.status,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    const adapter = createWebOpenPiAdapter({
      client: { ...client, openEventsStream: () => () => undefined, ...STUB_DAEMON_TICKET_METHODS },
      requestWorkspacePick: async () => ({ cancelled: true }),
    })
    const opened: string[] = []
    adapter.api.onSessionReady((r) => opened.push(r.sessionFile ?? ''))
    await adapter.bootstrap()
    expect(opened.at(-1)).toMatch(/^durable:\/\/[167]$/)
    adapter.dispose()

    // Registering unregDir at runtime immediately exposes conv 2 without restart.
    await sessionIndex.upsertWorkspace(unregDir)
    expect(await isAuthorizedWritableSession(sessionIndex, 2)).toBe(true)
    expect((await call('sessions.openMeta', { conversationId: 2 })).status).toBe(200)
    expect(
      (await call('sessions.prompt', { conversationId: 2, text: 'ok', requestId: 'r-ok' })).status
    ).toBe(200)
  })
})
