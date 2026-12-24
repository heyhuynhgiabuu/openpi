import { request as httpRequest } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { createInteractiveDaemonHandles } from '../daemon/runtimeInteractive'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer } from '../server/remote/server'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { openPermissionStore } from '../server/services/permissionStore'

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length > 0) await cleanups.pop()?.()
})

const makePng = (sizeBytes: number): Buffer => {
  const buf = Buffer.alloc(sizeBytes, 0x41)
  PNG_HEADER.copy(buf, 0)
  return buf
}

function rawPut(
  baseUrl: string,
  ticket: string,
  headers: Record<string, string>,
  chunks: readonly Buffer[]
): Promise<{ status: number; body: string }> {
  const url = new URL(`/api/uploads/${ticket}`, baseUrl)
  return new Promise((resolve) => {
    const req = httpRequest(
      { hostname: url.hostname, port: url.port, path: url.pathname, method: 'PUT', headers },
      (res) => {
        let body = ''
        res.on('data', (c) => {
          body += c.toString('utf8')
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      }
    )
    req.on('error', () => resolve({ status: 0, body: '' }))
    for (const chunk of chunks) req.write(chunk)
    req.end()
  })
}

async function setupEnv() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-uploads-')))
  const dataDir = path.join(root, 'data')
  const agentDir = path.join(root, 'agent')
  const wsDir = path.join(root, 'repo')
  const wsOther = path.join(root, 'other')
  for (const d of [dataDir, agentDir, wsDir, wsOther]) fs.mkdirSync(d, { recursive: true })
  const uploadsDir = path.join(dataDir, 'uploads')
  fs.mkdirSync(uploadsDir, { recursive: true })
  fs.writeFileSync(path.join(uploadsDir, 'stale-file'), 'old')

  const db = await openNodeSqliteDatabase(':memory:')
  await db.exec('PRAGMA foreign_keys = ON')
  const auth = new RemoteAuth(await RemoteDeviceStore.open(db))
  const sessionIndex = await SessionIndexStore.open(db)
  await sessionIndex.upsertWorkspace(wsDir)
  await sessionIndex.upsertWorkspace(wsOther)
  const seed = (id: number, cwd: string) =>
    sessionIndex.upsertDurableSession({
      path: `durable://${id}`,
      sessionId: `durable-${id}`,
      durableConversationId: id,
      rootConversationId: id,
      isBranchHead: true,
      cwd,
      workspacePath: cwd,
      title: `S${id}`,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    })
  await seed(1, wsDir)
  await seed(2, wsOther)

  const submitted: Array<{
    conversationId: number
    images?: Array<{ data: string; mimeType: string }>
  }> = []
  const fakeHost = {
    egressProxy: { isEnabled: () => false },
    providers: { getProviders: () => [], getModels: () => [] },
    isConversationAuthorized: async () => true,
    submitConversationInput: async (
      conversationId: number,
      _mode: string,
      _text: string,
      _reqId: string,
      images?: Array<{ data: string; mimeType: string }>
    ) => {
      submitted.push({ conversationId, images })
      return { ok: true as const }
    },
  }
  const interactive = createInteractiveDaemonHandles({
    dataDir,
    auth,
    sessionIndex,
    getDb: () => db,
    isControlEnabled: () => true,
  })
  expect(fs.readdirSync(uploadsDir)).toEqual([])

  const rpc = buildDaemonRpcDispatcher({
    agentDir,
    dataDir,
    version: '0.11.1',
    sessionIndex,
    permissionStore: await openPermissionStore(db, sessionIndex),
    notificationStore: createNotificationStore(db),
    // SAFETY: test double supplies only the methods reached by `sessions.prompt`.
    host: fakeHost as unknown as DurableMainHost,
    uiEvents: createDaemonUiEventController(new GateRegistry()),
    isControlEnabled: () => true,
    resolveDeviceRole: async () => 'owner',
    onSessionIndexChanged: () => undefined,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    uploads: interactive.uploads,
    db,
    isConversationAuthorized: async () => true,
  })
  const server = await startRemoteServer({
    auth,
    handlers: {},
    port: 0,
    host: '127.0.0.1',
    rpc,
    ticketRoutes: interactive.ticketRoutes,
  })
  const baseUrl = `http://127.0.0.1:${server.port}`

  cleanups.push(async () => {
    interactive.closeAll()
    expect(fs.readdirSync(uploadsDir)).toEqual([])
    await server.stop()
    await db.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const pair = async (name: string) => {
    const { code } = auth.beginPairing()
    const res = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ code, name }),
    })
    return ((await res.json()) as { deviceToken: string }).deviceToken
  }
  const jsonHeaders = (token: string) => ({
    authorization: `Bearer ${token}`,
    origin: baseUrl,
    'content-type': 'application/json',
  })
  const mint = async (token: string, size: number, mimeType = 'image/png', cwd = wsDir) => {
    const res = await fetch(`${baseUrl}/api/uploads/ticket`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ cwd, fileName: 'shot.png', mimeType, size }),
    })
    expect(res.status).toBe(200)
    return ((await res.json()) as { ticket: string }).ticket
  }
  const prompt = (token: string, body: Record<string, unknown>) =>
    fetch(`${baseUrl}/api/rpc/sessions.prompt`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify(body),
    })

  return { baseUrl, uploadsDir, submitted, pair, mint, prompt }
}

describe('daemon streaming image ticket uploads & sessions.prompt integration', () => {
  it('uploads a 5 MB PNG via ticket and consumes it through sessions.prompt', async () => {
    const env = await setupEnv()
    const token = await env.pair('dev-a')
    const tokenB = await env.pair('dev-b')
    const bigPng = makePng(5 * 1024 * 1024)
    const ticket = await env.mint(token, bigPng.byteLength)

    const putRes = await fetch(`${env.baseUrl}/api/uploads/${ticket}`, {
      method: 'PUT',
      headers: { origin: env.baseUrl, 'content-type': 'image/png' },
      body: new Uint8Array(bigPng),
    })
    expect(putRes.status).toBe(200)
    const { uploadId } = (await putRes.json()) as { uploadId: string }

    const negativeChecks: Array<[string, Record<string, unknown>, number]> = [
      [tokenB, { conversationId: 1, text: '', uploadIds: [uploadId], requestId: 'r1' }, 403],
      [token, { conversationId: 2, text: '', uploadIds: [uploadId], requestId: 'r2' }, 403],
      [
        token,
        {
          conversationId: 1,
          text: '',
          images: Array.from({ length: 4 }, () => ({ data: 'AA==', mimeType: 'image/png' })),
          uploadIds: [uploadId],
          requestId: 'r3',
        },
        400,
      ],
    ]
    for (const [tok, body, status] of negativeChecks) {
      expect((await env.prompt(tok, body)).status).toBe(status)
    }

    const okRes = await env.prompt(token, {
      conversationId: 1,
      text: '',
      uploadIds: [uploadId],
      requestId: 'r4',
    })
    expect(okRes.status).toBe(200)
    expect(env.submitted).toHaveLength(1)
    expect(Buffer.from(env.submitted[0]?.images?.[0]?.data ?? '', 'base64').byteLength).toBe(
      bigPng.byteLength
    )
    expect(fs.readdirSync(env.uploadsDir)).toEqual([])
  })

  it('rejects bad magic bytes, wrong MIME, oversize payloads, bad Origin/Sec-Fetch-Site, and replays without leaking tickets', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const env = await setupEnv()
    const token = await env.pair('dev-sec')

    const okPng = makePng(16)
    const put = (tk: string, hdrs: Record<string, string>, chunks: readonly Buffer[]) =>
      rawPut(env.baseUrl, tk, hdrs, chunks)
    const tOrigin = await env.mint(token, 64)
    const originCases: Array<[Record<string, string>, number]> = [
      [{ origin: 'http://evil.test', 'content-type': 'image/png' }, 403],
      [{ origin: env.baseUrl, 'sec-fetch-site': 'cross-site', 'content-type': 'image/png' }, 403],
      [{ origin: env.baseUrl, 'content-type': 'image/jpeg' }, 415],
      [{ origin: env.baseUrl, 'content-type': 'image/png' }, 401],
    ]
    for (const [hdrs, expected] of originCases) {
      expect((await put(tOrigin, hdrs, [okPng])).status).toBe(expected)
    }

    const tMagic = await env.mint(token, 64)
    const tBig = await env.mint(token, 16)
    const tLen = await env.mint(token, 16)
    const bodyCases: Array<[string, Record<string, string>, Buffer[], number]> = [
      [
        tMagic,
        { origin: env.baseUrl, 'content-type': 'image/png' },
        [Buffer.from('not-a-png-12345678')],
        415,
      ],
      [
        tBig,
        { origin: env.baseUrl, 'content-type': 'image/png' },
        [makePng(12), Buffer.alloc(32, 0x42)],
        413,
      ],
      [
        tLen,
        { origin: env.baseUrl, 'content-type': 'image/png', 'content-length': '999' },
        [okPng],
        413,
      ],
    ]
    for (const [tk, hdrs, chunks, expected] of bodyCases) {
      expect((await put(tk, hdrs, chunks)).status).toBe(expected)
    }

    expect(fs.readdirSync(env.uploadsDir)).toEqual([])
    const logged = warnSpy.mock.calls.flat().join(' ')
    expect(logged).not.toContain(tOrigin)
    expect(logged).not.toContain(tMagic)
  })
})
