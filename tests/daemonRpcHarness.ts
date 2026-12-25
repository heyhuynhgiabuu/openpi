import http from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { vi } from 'vitest'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { buildWebUiManifest, serveWebUiRequest } from '../daemon/webUi'
import { RemoteAuth } from '../server/remote/auth'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { openPermissionStore } from '../server/services/permissionStore'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'

export interface RpcTestContext {
  server: RunningRemoteServer
  origin: string
  headers: Record<string, string>
  wsDir: string
  outsideDir: string
  agentDir: string
  hostCalls: {
    submit: ReturnType<typeof vi.fn>
    create: ReturnType<typeof vi.fn>
    setKey: ReturnType<typeof vi.fn>
  }
  setControl: (next: boolean) => void
  cleanup: () => Promise<void>
}

export function sendRaw(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      let buf = ''
      res.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: buf }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

export async function setupRpcTestServer(options: {
  withWebUi?: boolean
}): Promise<RpcTestContext> {
  const dirs: string[] = []
  const makeDir = (prefix: string): string => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
    dirs.push(dir)
    return dir
  }

  const dataDir = makeDir('openpi-rpc-data-')
  const agentDir = makeDir('openpi-rpc-agent-')
  const wsDir = makeDir('openpi-rpc-ws-')
  const outsideDir = makeDir('openpi-rpc-out-')
  const db = await openNodeSqliteDatabase(':memory:')
  await db.exec('PRAGMA foreign_keys = ON')
  const sessionIndex = await SessionIndexStore.open(db)
  await sessionIndex.upsertWorkspace(wsDir)
  await sessionIndex.upsertDurableSession({
    path: 'durable://1',
    sessionId: 'durable-1',
    durableConversationId: 1,
    rootConversationId: 1,
    isBranchHead: true,
    cwd: wsDir,
    workspacePath: wsDir,
    title: 'Seeded',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  })
  const permissionStore = await openPermissionStore(db, sessionIndex)
  const notificationStore = createNotificationStore(db)

  mkdirSync(path.join(wsDir, '.pi'), { recursive: true })
  writeFileSync(path.join(outsideDir, 'leak.json'), JSON.stringify({ colors: { fg: '#112233' } }))
  symlinkSync(outsideDir, path.join(wsDir, '.pi', 'themes'))

  let controlEnabled = false
  const hostCalls = {
    submit: vi.fn(async () => ({ ok: true as const })),
    create: vi.fn(async () => {
      throw new Error('/secret/internal/path boom')
    }),
    setKey: vi.fn(async () => undefined),
  }
  const fakeHost = {
    egressProxy: { isEnabled: () => false },
    providers: {
      setProviderKey: hostCalls.setKey,
      reloadCustomProviders: vi.fn(async () => undefined),
    },
    submitConversationInput: hostCalls.submit,
    createBackgroundConversation: hostCalls.create,
    abortConversation: vi.fn(async () => undefined),
    removeActivity: vi.fn(async () => false),
    restoreActivity: vi.fn(async () => undefined),
    endRemoval: vi.fn(),
    resolveExtensionUi: vi.fn(() => true),
  }
  const uiEvents = createDaemonUiEventController(new GateRegistry())
  const rpc = buildDaemonRpcDispatcher({
    agentDir,
    dataDir,
    version: '0.11.1',
    sessionIndex,
    permissionStore,
    notificationStore,
    // SAFETY: fake host implements only the methods invoked by the tested RPC routes.
    host: fakeHost as unknown as DurableMainHost,
    uiEvents,
    isControlEnabled: () => controlEnabled,
    resolveDeviceRole: async () => 'owner',
    onSessionIndexChanged: () => undefined,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    isConversationAuthorized: async () => false,
  })

  let serveWebUi:
    | ((req: http.IncomingMessage, pathname: string, res: http.ServerResponse) => Promise<boolean>)
    | undefined
  if (options.withWebUi) {
    const webDir = makeDir('openpi-rpc-web-')
    mkdirSync(path.join(webDir, 'assets'))
    writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>Coca Web</title>')
    writeFileSync(path.join(webDir, 'favicon.ico'), 'ico')
    writeFileSync(path.join(webDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(path.join(webDir, 'apple-touch-icon.png'), Buffer.from([137, 80, 78, 71]))
    writeFileSync(path.join(webDir, 'icon-192.png'), Buffer.from([137, 80, 78, 71]))
    writeFileSync(path.join(webDir, 'icon-512.png'), Buffer.from([137, 80, 78, 71]))
    writeFileSync(path.join(webDir, 'manifest.webmanifest'), '{"name":"Coca"}')
    writeFileSync(path.join(webDir, 'sw.js'), 'self.addEventListener("push", () => {})')
    writeFileSync(path.join(webDir, 'assets', 'app-123.js'), 'console.log(1)')
    const manifest = buildWebUiManifest(webDir)
    if (!manifest) throw new Error('expected manifest')
    serveWebUi = (req, pathname, res) => serveWebUiRequest(manifest, pathname, res, req)
  }

  const rows: Array<{
    id: number
    name: string
    role: 'owner' | 'operator' | 'viewer'
    tokenHash: string
    createdAt: string
    lastSeenAt: string
    revokedAt: string | null
  }> = []
  const store = {
    create: async (name: string, tokenHash: string, now: Date) => {
      const id = rows.length + 1
      rows.push({
        id,
        name,
        role: 'owner',
        tokenHash,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        revokedAt: null,
      })
      return id
    },
    list: async () => rows,
    touch: async () => undefined,
    isActive: async (id: number) => rows.some((r) => r.id === id && r.revokedAt === null),
    findActiveByHash: async (hash: string) =>
      rows.find((r) => r.tokenHash === hash && r.revokedAt === null) ?? null,
    getActiveRole: async (id: number) =>
      rows.find((r) => r.id === id && r.revokedAt === null)?.role ?? null,
    setRole: async (id: number, role: 'owner' | 'operator' | 'viewer') => {
      const target = rows.find((r) => r.id === id && r.revokedAt === null)
      if (!target) return 'not_found' as const
      target.role = role
      return 'ok' as const
    },
    revoke: async () => true,
  }
  // SAFETY: fake device store implements every method called by `RemoteAuth`.
  const auth = new RemoteAuth(store as unknown as ConstructorParameters<typeof RemoteAuth>[0])
  const pairing = auth.beginPairing()
  const paired = await auth.pair(pairing.code, 'web', '127.0.0.1')
  if (!paired.ok) throw new Error('expected pairing to succeed')

  const server = await startRemoteServer({
    auth,
    handlers: {},
    port: 0,
    host: '127.0.0.1',
    rpc,
    serveWebUi,
  })
  const origin = `http://127.0.0.1:${server.port}`
  const headers = {
    authorization: `Bearer ${paired.deviceToken}`,
    origin,
    'content-type': 'application/json',
  }
  return {
    server,
    origin,
    headers,
    wsDir,
    outsideDir,
    agentDir,
    hostCalls,
    setControl: (next) => {
      controlEnabled = next
    },
    cleanup: async () => {
      await server.stop()
      await db.close()
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    },
  }
}
