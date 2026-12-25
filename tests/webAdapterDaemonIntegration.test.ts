import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { GateRegistry } from '../server/remote/gates'
import { openPermissionStore } from '../server/services/permissionStore'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { createDaemonClient, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  runtimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'

afterEach(() => {
  resetRuntimeCapabilities()
  vi.restoreAllMocks()
})

describe('WebOpenPiAdapter against real buildDaemonRpcDispatcher', () => {
  it('validates real daemon RPC payloads including archived durable session mapping', async () => {
    const dataDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'openpi-web-rpc-data-')))
    const agentDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'openpi-web-rpc-agent-')))
    const wsDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'openpi-web-rpc-ws-')))
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      await db.exec('PRAGMA foreign_keys = ON')
      const sessionIndex = await SessionIndexStore.open(db)
      await sessionIndex.upsertWorkspace(wsDir)
      await sessionIndex.upsertDurableSession({
        path: 'durable://7',
        sessionId: 'durable-7',
        durableConversationId: 7,
        rootConversationId: 7,
        isBranchHead: true,
        cwd: wsDir,
        workspacePath: wsDir,
        title: 'Archived work',
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T01:00:00.000Z',
        lastModel: 'claude-sonnet',
      })
      await sessionIndex.markDurableSessionsArchived(['durable://7'], '2026-12-20T02:00:00.000Z')
      const permissionStore = await openPermissionStore(db, sessionIndex)
      const notificationStore = createNotificationStore(db)
      const fakeHost = {
        egressProxy: { isEnabled: () => false },
        providers: {
          getProviders: () => [
            {
              id: 'anthropic',
              displayName: 'Anthropic',
              configured: true,
              modelCount: 1,
              authMethods: ['api_key'],
            },
          ],
          getModels: () => [],
        },
      }
      const dispatch = buildDaemonRpcDispatcher({
        agentDir,
        dataDir,
        version: '0.11.1',
        sessionIndex,
        permissionStore,
        notificationStore,
        // SAFETY: test double supplies only the host slices called by the asserted read RPCs.
        host: fakeHost as unknown as DurableMainHost,
        uiEvents: createDaemonUiEventController(new GateRegistry()),
        isControlEnabled: () => true,
        resolveDeviceRole: async () => 'owner',
        onSessionIndexChanged: () => undefined,
        onNotificationsChanged: async () => undefined,
        onPermissionsChanged: () => undefined,
        isConversationAuthorized: async () => false,
      })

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
          const method = decodeURIComponent(url.pathname.slice('/api/rpc/'.length))
          const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
          const res = await dispatch.dispatch(method, rawBody, { deviceId: 1 })
          return new Response(JSON.stringify(res.body), {
            status: res.status,
            headers: { 'content-type': 'application/json' },
          })
        },
      })

      const adapter = createWebOpenPiAdapter({
        client,
        requestWorkspacePick: async () => ({ cancelled: true }),
      })
      const archived = await adapter.api.listArchivedSessions()
      expect(archived).toEqual([
        {
          archivedPath: 'durable://7',
          originalPath: 'durable://7',
          title: 'Archived work',
          workspaceName: path.basename(wsDir),
          archivedAt: Date.parse('2026-12-20T02:00:00.000Z'),
        },
      ])
      expect(await adapter.api.getSessions({ limit: 10 })).toEqual([])
      expect(await adapter.api.getWorkspaces()).toHaveLength(1)
      expect((await adapter.api.getSettings()).global).toEqual({})
      expect((await adapter.api.getPermissionSettings()).rules).toEqual([])
      expect((await adapter.api.getProviders())[0]?.id).toBe('anthropic')
      await expect(adapter.api.getPref('policy.sandbox_network_egress')).rejects.toMatchObject({
        status: 403,
        code: 'forbidden_pref_key',
      })
      await expect(
        adapter.api.setPref('policy.sandbox_network_egress', 'true')
      ).rejects.toMatchObject({ status: 403, code: 'forbidden_pref_key' })
      await expect(
        client.rpc('sessions.openMeta', { conversationId: 7, requireActive: true })
      ).rejects.toMatchObject({ status: 404, code: 'not_found' })
      adapter.dispose()
    } finally {
      await db.close()
      rmSync(dataDir, { recursive: true, force: true })
      rmSync(agentDir, { recursive: true, force: true })
      rmSync(wsDir, { recursive: true, force: true })
    }
  })

  it('does not mutate capabilities or open SSE when disposed while capabilities() is in flight', async () => {
    let resolveCaps: (value: { controlEnabled: boolean; hasActiveSession: boolean }) => void = () =>
      undefined
    const openGlobalEvents = vi.fn(() => vi.fn())
    const rpc = vi.fn(async () => []) as DaemonClient['rpc']
    const client: DaemonClient = {
      baseUrl: 'http://127.0.0.1:8788',
      pair: vi.fn(async () => ({ deviceToken: 'tok', deviceName: 'Test' })),
      health: vi.fn(async () => ({ ok: true })),
      capabilities: () =>
        new Promise((resolve) => {
          resolveCaps = resolve
        }),
      rpc,
      openEventsStream: vi.fn(() => vi.fn()),
      openGlobalEvents,
      openConversationEvents: vi.fn(() => vi.fn()),
      openFileSession: vi.fn(async () => 1800),
      closeFileSession: vi.fn(async () => undefined),
      ...STUB_DAEMON_TICKET_METHODS,
    }
    const adapter = createWebOpenPiAdapter({
      client,
      requestWorkspacePick: async () => ({ cancelled: true }),
    })

    const bootPromise = adapter.bootstrap()
    adapter.dispose()
    resolveCaps({ controlEnabled: true, hasActiveSession: false })
    await bootPromise
    flush()

    expect(runtimeCapabilities().isWebMode).toBe(false)
    expect(openGlobalEvents).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })
})
