import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildDeviceRpcMethods } from '../daemon/rpc/deviceMethods'
import { createDaemonMcpOAuthController } from '../daemon/rpc/mcpOAuthController'
import { defineRpcMethod } from '../daemon/rpc/types'
import { handleUploadPutStream } from '../daemon/uploadHttp'
import { DaemonUploadStore } from '../daemon/uploadStore'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { handleRpcHttpRequest } from '../server/remote/serverRpc'
import { SseHub } from '../server/remote/sse'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import type { SseFrame, SseStatus } from '../src/lib/daemon/sseStream'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'

let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

async function makeTempDb() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-pr1a-sec-')))
  tempDirs.push(root)
  activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
  return { root, db: activeDb.db }
}

describe('PR 1a R1 security & continuity edge cases', () => {
  it('migrates pre-PR-1a remote_devices lacking role column and guards last-owner revoke', async () => {
    const { db } = await makeTempDb()
    await db.exec(`
      create table remote_devices (
        id integer primary key autoincrement,
        name text not null,
        token_hash text not null unique,
        created_at text not null,
        last_seen_at text,
        revoked_at text
      )
    `)
    await db.run(
      'insert into remote_devices (name, token_hash, created_at) values (?, ?, ?)',
      'legacy-mac',
      'a'.repeat(64),
      new Date().toISOString()
    )
    const store = await RemoteDeviceStore.open(db)
    const rows = await store.list()
    expect(rows[0]?.role).toBe('owner')

    const auth = new RemoteAuth(store)
    const rpc = createRpcDispatcher({
      methods: new Map(buildDeviceRpcMethods({ auth, deviceStore: store })),
      isControlEnabled: () => true,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })
    const { code } = auth.beginPairing()
    const second = await auth.pair(code, 'second-owner', '127.0.0.1')
    if (!second.ok) throw new Error('pair failed')
    // Demote legacy owner to operator so second is the sole remaining active owner.
    expect(await auth.setDeviceRole(rows[0].id, 'operator')).toBe('ok')
    expect(
      (
        await rpc.dispatch(
          'devices.revoke',
          { deviceId: second.device.id },
          { deviceId: rows[0].id, role: 'owner' }
        )
      ).status
    ).toBe(403)
    expect(await auth.revokeDeviceGuarded(second.device.id)).toBe('last_owner')
  })

  it('re-checks live role after POST body streaming (blocks TOCTOU downgrade)', async () => {
    const { db } = await makeTempDb()
    const store = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(store)
    const { code: c1 } = auth.beginPairing()
    const owner = await auth.pair(c1, 'owner', '127.0.0.1')
    const { code: c2 } = auth.beginPairing()
    const target = await auth.pair(c2, 'demote-me', '127.0.0.1')
    if (!owner.ok || !target.ok) throw new Error('pair failed')

    const executed = vi.fn()
    const rpc = createRpcDispatcher({
      methods: new Map([
        [
          'admin.op',
          defineRpcMethod({
            access: 'admin',
            maxBodyBytes: 1024,
            schema: z.object({}).strict(),
            handler: () => {
              executed()
              return { ok: true }
            },
          }),
        ],
      ]),
      isControlEnabled: () => true,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })

    const req = Object.assign(new EventEmitter(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      destroy: vi.fn(),
    })
    let statusCode = 0
    let body = ''
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code: number) {
        statusCode = code
        this.headersSent = true
      },
      end: (chunk?: string) => {
        body = chunk ?? ''
      },
    })
    const pending = handleRpcHttpRequest(
      rpc,
      'admin.op',
      target.device.id,
      'owner',
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse
    )
    // Downgrade while body streams in.
    await auth.setDeviceRole(target.device.id, 'operator')
    req.emit('data', Buffer.from('{}'))
    req.emit('end')
    await pending
    expect(statusCode).toBe(403)
    expect(JSON.parse(body).error).toBe('insufficient_role')
    expect(executed).not.toHaveBeenCalled()
  })

  it('purges device-targeted OAuth ring entries on downgrade and allows re-promoted mcpOAuth', async () => {
    const { root, db } = await makeTempDb()
    const hub = new SseHub(new GateRegistry())
    hub.start()
    const resA = Object.assign(new EventEmitter(), {
      writableLength: 0,
      destroyed: false,
      write: vi.fn(),
      destroy: vi.fn(),
    })
    const out: string[] = []
    resA.write.mockImplementation((chunk: string) => {
      out.push(chunk)
      return true
    })
    hub.attachMultiplexed(resA as unknown as ServerResponse, 1, { conversationId: null })
    hub.sendToDevice(1, 'provider_login_event', { type: 'device_code', code: 'SECRET' })
    const cursorMatch = out.join('').match(/id: ([a-f0-9]{16}:\d+)/)
    const beforeCursor = `${cursorMatch?.[1]?.split(':')[0] ?? ''}:0`
    hub.purgeDeviceEvents(1)

    const replayOut: string[] = []
    const resB = Object.assign(new EventEmitter(), {
      writableLength: 0,
      destroyed: false,
      write: (chunk: string) => {
        replayOut.push(chunk)
        return true
      },
      destroy: vi.fn(),
    })
    hub.attachMultiplexed(resB as unknown as ServerResponse, 1, {
      conversationId: null,
      cursor: beforeCursor,
    })
    expect(replayOut.join('')).not.toContain('SECRET')
    hub.stop()

    // cancelDevice must NOT poison revokedDevices so re-promoted owners can sign in again.
    const sessionIndex = await SessionIndexStore.open(db)
    const startAsyncSignIn = vi.fn(async () => ({ kind: 'authorized' as const }))
    const ctrl = createDaemonMcpOAuthController({
      agentDir: root,
      dataDir: root,
      sessionIndex,
      host: {
        getMcpOAuth: async () =>
          ({
            startAsyncSignIn,
            cancelSignInsByOwner: vi.fn(),
          }) as unknown as Awaited<
            ReturnType<Parameters<typeof createDaemonMcpOAuthController>[0]['host']['getMcpOAuth']>
          >,
        reloadMcp: async () => undefined,
      },
      hub: { hasGlobalDeviceClient: () => true, sendToDevice: () => undefined },
    })
    ctrl.cancelDevice(7)
    const signInSpec = new Map(ctrl.methods).get('mcp.signIn')
    expect(signInSpec).toBeDefined()
    const res = await signInSpec?.handler({ name: 'docs' }, { deviceId: 7 })
    expect(res).toEqual({ ok: true })
    expect(startAsyncSignIn).toHaveBeenCalledTimes(1)
  })

  it('rejects mid-flight demoted device during upload PUT commit', async () => {
    const { root } = await makeTempDb()
    const uploads = new DaemonUploadStore({ dataDir: root })
    const { ticket } = uploads.mintTicket(9, {
      cwd: root,
      rootCwd: root,
      mimeType: 'image/png',
      maxBytes: 1024,
    })
    const req = Object.assign(new EventEmitter(), {
      headers: { 'content-type': 'image/png' },
      rawHeaders: ['content-type', 'image/png'],
      destroy: vi.fn(),
    })
    let statusCode = 0
    let body = ''
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(code: number) {
        statusCode = code
        this.headersSent = true
      },
      end: (chunk?: string) => {
        body = chunk ?? ''
      },
    })
    let roleChecks = 0
    const pending = handleUploadPutStream(
      {
        uploads,
        isControlEnabled: () => true,
        isDeviceActive: async () => true,
        canDeviceMutate: async () => {
          roleChecks += 1
          return roleChecks === 1
        },
      },
      ticket,
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse
    )
    await vi.waitFor(() => expect(req.listenerCount('data')).toBeGreaterThan(0))
    req.emit('data', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]))
    req.emit('end')
    await pending
    expect(roleChecks).toBe(2)
    expect(statusCode).toBe(403)
    expect(JSON.parse(body).error).toBe('insufficient_role')
    expect(fs.readdirSync(uploads.stagingDir)).toEqual([])
  })

  it('falls back to conv=null on 404 and ignores stale onStatus closed on switch', () => {
    const calls: Array<{
      conv: number | null | undefined
      onFrame: (f: SseFrame) => void
      onStatus?: (s: SseStatus) => void
    }> = []
    const client: DaemonClient = {
      baseUrl: 'http://127.0.0.1:8788',
      pair: vi.fn(),
      health: vi.fn(),
      capabilities: vi.fn(),
      rpc: vi.fn() as DaemonClient['rpc'],
      openEventsStream: vi.fn(({ conversationId, onFrame, onStatus }) => {
        calls.push({ conv: conversationId, onFrame, onStatus })
        return () => onStatus?.('closed')
      }),
      openGlobalEvents: vi.fn(() => vi.fn()),
      openConversationEvents: vi.fn(() => vi.fn()),
      openFileSession: vi.fn(async () => 1800),
      closeFileSession: vi.fn(async () => undefined),
      ...STUB_DAEMON_TICKET_METHODS,
    }
    const statuses: SseStatus[] = []
    const state = createWebTabState(client, (s) => statuses.push(s))
    state.openConversationStream(42)
    calls[0]?.onStatus?.('connected')
    calls[0]?.onFrame({ event: 'not_found', data: {} })
    expect(calls.map((c) => c.conv)).toEqual([42, null])
    expect(statuses).toEqual(['connected'])
    state.dispose()
  })
})
