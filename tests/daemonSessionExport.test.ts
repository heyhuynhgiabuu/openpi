import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionExportHandler } from '../daemon/fileExport'
import { FileSessionStore } from '../daemon/fileSession'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { createWebExportMethods } from '../src/lib/daemon/webOpenPiExport'
import type { WebTabState } from '../src/lib/daemon/webOpenPiState'

const dirs: string[] = []
let activeServer: RunningRemoteServer | null = null
let activeDb: Awaited<ReturnType<typeof openNodeSqliteDatabase>> | null = null

function makeTempDir(prefix = 'openpi-export-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await activeServer?.stop()
  activeServer = null
  await activeDb?.close()
  activeDb = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function setupExportServer(options: {
  agentDir: string
  authorizedIds: readonly number[]
  exportConversation: (conversationId: number, targetPath: string) => Promise<void>
}) {
  const db = await openNodeSqliteDatabase(':memory:')
  activeDb = db
  const store = await RemoteDeviceStore.open(db)
  const auth = new RemoteAuth(store)
  const fileSessions = new FileSessionStore()
  const server = await startRemoteServer({
    auth,
    handlers: {},
    port: 0,
    host: '127.0.0.1',
    fileRoutes: {
      fileSessions,
      isDeviceActive: (deviceId) => auth.isDeviceActive(deviceId),
      serveFile: async (_req, res) => {
        res.writeHead(404).end()
      },
      serveExport: createSessionExportHandler({
        agentDir: options.agentDir,
        isAuthorizedWritableSession: (id) => options.authorizedIds.includes(id),
        exportConversation: options.exportConversation,
      }),
    },
  })
  activeServer = server
  const base = `http://127.0.0.1:${server.port}`
  const { code } = auth.beginPairing()
  const pairRes = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ code, name: 'web' }),
  })
  const { deviceToken } = (await pairRes.json()) as { deviceToken: string }
  const sessionRes = await fetch(`${base}/api/files/session`, {
    method: 'POST',
    headers: { authorization: `Bearer ${deviceToken}`, origin: base },
  })
  const rawCookie = sessionRes.headers.get('set-cookie')?.split(';')[0] ?? ''
  if (!rawCookie) throw new Error('Expected file session cookie')
  return { base, cookie: rawCookie }
}

function listExportTmpEntries(agentDir: string): string[] {
  const tmpDir = path.join(agentDir, 'sessions', '_export_tmp')
  return fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : []
}

describe('GET /api/files/export/:id', () => {
  it('enforces cookie auth, sec-fetch-site, id validation, authorization, headers, and temp cleanup', async () => {
    const agentDir = makeTempDir()
    const payload =
      '{"type":"session","version":3,"id":"durable-7"}\n{"type":"message","text":"ok"}\n'
    const { base, cookie } = await setupExportServer({
      agentDir,
      authorizedIds: [7],
      exportConversation: async (_id, targetPath) => {
        expect(fs.existsSync(targetPath)).toBe(false)
        fs.writeFileSync(targetPath, payload, 'utf8')
      },
    })

    expect((await fetch(`${base}/api/files/export/7`)).status).toBe(401)
    expect(
      (
        await fetch(`${base}/api/files/export/7`, {
          headers: { cookie, 'sec-fetch-site': 'cross-site' },
        })
      ).status
    ).toBe(403)
    expect((await fetch(`${base}/api/files/export/abc`, { headers: { cookie } })).status).toBe(400)
    expect((await fetch(`${base}/api/files/export/99`, { headers: { cookie } })).status).toBe(403)

    const ok = await fetch(`${base}/api/files/export/7`, { headers: { cookie } })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
    expect(ok.headers.get('content-disposition')).toBe(
      'attachment; filename="openpi-session-7.jsonl"'
    )
    expect(ok.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(ok.headers.get('cross-origin-resource-policy')).toBe('same-origin')
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    expect(ok.headers.get('cache-control')).toBe('private, no-store')
    expect(ok.headers.get('content-length')).toBe(String(Buffer.byteLength(payload)))
    expect(await ok.text()).toBe(payload)
    await vi.waitFor(() => expect(listExportTmpEntries(agentDir)).toEqual([]))
  })

  it('caps concurrent exports per device at 2 and cleans up temp dirs on export errors', async () => {
    const agentDir = makeTempDir()
    const releases: Array<() => void> = []
    let failNext = false
    const { base, cookie } = await setupExportServer({
      agentDir,
      authorizedIds: [1],
      exportConversation: async (_id, targetPath) => {
        if (failNext) throw new Error('boom')
        await new Promise<void>((resolve) => {
          releases.push(() => {
            fs.writeFileSync(targetPath, '{"ok":true}\n', 'utf8')
            resolve()
          })
        })
      },
    })

    const r1 = fetch(`${base}/api/files/export/1`, { headers: { cookie } })
    const r2 = fetch(`${base}/api/files/export/1`, { headers: { cookie } })
    await vi.waitFor(() => expect(releases).toHaveLength(2))

    const r3 = await fetch(`${base}/api/files/export/1`, { headers: { cookie } })
    expect(r3.status).toBe(429)

    for (const release of releases) release()
    const [res1, res2] = await Promise.all([r1, r2])
    expect(res1.status).toBe(200)
    expect(res2.status).toBe(200)
    await res1.text()
    await res2.text()
    await vi.waitFor(() => expect(listExportTmpEntries(agentDir)).toEqual([]))

    failNext = true
    const errRes = await fetch(`${base}/api/files/export/1`, { headers: { cookie } })
    expect(errRes.status).toBe(500)
    expect(listExportTmpEntries(agentDir)).toEqual([])
  })
})

describe('createWebExportMethods', () => {
  it('opens a file session, fetches from client.baseUrl, and returns downloaded metadata', async () => {
    const openFileSession = vi.fn(async () => 900)
    const fetchSpy = vi.fn(
      async () =>
        new Response('{"type":"session"}\n', {
          status: 200,
          headers: { 'content-disposition': 'attachment; filename="openpi-session-5.jsonl"' },
        })
    )
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => undefined,
    })
    const state = {
      activeConversationId: 5,
      client: { baseUrl: 'http://127.0.0.1:9999', openFileSession },
    } as unknown as WebTabState

    const methods = createWebExportMethods(state)
    const result = await methods.exportSessionBundle()
    expect(openFileSession).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith('http://127.0.0.1:9999/api/files/export/5', {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'manual',
    })
    expect(result).toEqual({ status: 'downloaded', filename: 'openpi-session-5.jsonl' })

    fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 429 }))
    expect(await methods.exportSessionBundle()).toEqual({
      status: 'error',
      message: 'Too many concurrent exports. Try again shortly.',
    })
  })
})
