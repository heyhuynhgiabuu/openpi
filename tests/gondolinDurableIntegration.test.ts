import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { buildGondolinRpcMethods } from '../daemon/rpc/gondolinMethods'
import { buildSessionRpcMethods } from '../daemon/rpc/sessionMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import type { GondolinVmLike } from '../server/pi/durable/gondolinEnv'
import { createGondolinVmPool } from '../server/pi/durable/gondolinPool'
import { planUnifiedPolicy } from '../server/pi/durable/policyEvaluation'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import { createGondolinSecretStore } from '../server/services/gondolinSecretStore'
import { runMigrations } from '../server/session/sessionMigration'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const testCipher: CredentialCipher = {
  isAvailable: async () => true,
  encrypt: async (p) => Buffer.from(p, 'utf8'),
  decrypt: async (b) => b.toString('utf8'),
}

describe('Gondolin policy, VM pooling/eviction, and RPC role boundaries', () => {
  it('allows /workspace reads in Scoped mode, hard-blocks outside paths & host MCP even in YOLO mode', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'coca-gondolin-pol-'))
    tempDirs.push(ws)
    fs.writeFileSync(path.join(ws, 'app.ts'), 'export {}\n', 'utf8')

    // 1. /workspace/app.ts resolves inside ws without outside-workspace gate.
    const okRead = await planUnifiedPolicy(
      { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: '/workspace/app.ts' } },
      { workspacePath: ws, isGondolin: true, mode: 'scoped', requireWorkspaceScope: true }
    )
    expect(okRead.kind).toBe('allow')

    // 2. Host skill path & outside paths are hard-blocked even in YOLO mode.
    const skillPath = path.join(os.homedir(), '.pi', 'agent', 'skills', 'demo', 'SKILL.md')
    const blockedSkill = await planUnifiedPolicy(
      { type: 'toolCall', id: 'c2', name: 'read', arguments: { path: skillPath } },
      { workspacePath: ws, isGondolin: true, mode: 'yolo', requireWorkspaceScope: true }
    )
    expect(blockedSkill.kind).toBe('block')

    // 3. Host MCP tool is hard-blocked even in YOLO mode.
    const blockedMcp = await planUnifiedPolicy(
      { type: 'toolCall', id: 'c3', name: 'mcp__demo__run', arguments: {} },
      { workspacePath: ws, isGondolin: true, mode: 'yolo', requireWorkspaceScope: true }
    )
    expect(blockedMcp.kind).toBe('block')
    if (blockedMcp.kind === 'block') {
      expect(blockedMcp.reason).toMatch(/host MCP tools are disabled/i)
    }
  })

  it('pools VMs by rootConversationId, isolates forks, and evicts on secret/rule changes', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'coca-gondolin-pool-'))
    tempDirs.push(ws)
    let created = 0
    let closed = 0
    const pool = createGondolinVmPool({
      getEgressRules: () => [],
      createVm: async (): Promise<GondolinVmLike> => {
        created += 1
        return {
          backend: 'gondolin-krun',
          exec: () => Object.assign(Promise.resolve({ exitCode: 0 }), { async *output() {} }),
          close: async () => void (closed += 1),
        }
      },
    })

    try {
      const vm1 = await pool.acquire(10, ws, () => false)
      const vm1Again = await pool.acquire(10, ws, () => false)
      const vmFork = await pool.acquire(11, ws, () => false)
      expect(vm1).toBe(vm1Again)
      expect(vmFork).not.toBe(vm1)
      expect(created).toBe(2)

      await pool.evictConversation(10)
      expect(closed).toBe(1)

      await pool.evictAll()
      expect(closed).toBe(2)
    } finally {
      await pool.closeAll()
    }
  })

  it('enforces admin role on gondolin.setSecret/deleteSecret and allows read on status/listSecrets', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const devices = await RemoteDeviceStore.open(db)
    const auth = new RemoteAuth(devices)
    const secretStore = createGondolinSecretStore(db, testCipher)
    const methods = buildGondolinRpcMethods({
      secretStore,
      probeStatus: async () => ({
        supported: true,
        vmm: 'krun',
        assetsReady: false,
        platform: 'darwin',
        arch: 'arm64',
      }),
    })
    const rpc = createRpcDispatcher({
      methods: new Map(methods),
      isControlEnabled: () => true,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
    })

    try {
      const owner = await auth.pair(auth.beginPairing().code, 'Owner', '127.0.0.1')
      const operator = await auth.pair(auth.beginPairing().code, 'Op', '127.0.0.1')
      const viewer = await auth.pair(auth.beginPairing().code, 'Viewer', '127.0.0.1')
      if (!owner.ok || !operator.ok || !viewer.ok) throw new Error('pair failed')
      await auth.setDeviceRole(operator.device.id, 'operator')
      await auth.setDeviceRole(viewer.device.id, 'viewer')

      // Operator & viewer cannot set secrets (403).
      const opSet = await rpc.dispatch(
        'gondolin.setSecret',
        { name: 'GH_TOKEN', hosts: ['api.github.com'], value: 'secret' },
        { deviceId: operator.device.id }
      )
      expect(opSet.status).toBe(403)
      const viewerSet = await rpc.dispatch(
        'gondolin.setSecret',
        { name: 'GH_TOKEN', hosts: ['api.github.com'], value: 'secret' },
        { deviceId: viewer.device.id }
      )
      expect(viewerSet.status).toBe(403)

      // Owner can set, list (metadata only), and delete secrets.
      const ownerSet = await rpc.dispatch(
        'gondolin.setSecret',
        { name: 'GH_TOKEN', hosts: ['api.github.com'], value: 'secret_val_999' },
        { deviceId: owner.device.id }
      )
      expect(ownerSet.status).toBe(200)
      expect(JSON.stringify(ownerSet.body)).not.toContain('secret_val_999')

      const viewerList = await rpc.dispatch(
        'gondolin.listSecrets',
        {},
        { deviceId: viewer.device.id }
      )
      expect(viewerList.status).toBe(200)
      expect(JSON.stringify(viewerList.body)).toContain('GH_TOKEN')
      expect(JSON.stringify(viewerList.body)).not.toContain('secret_val_999')

      const ownerDel = await rpc.dispatch(
        'gondolin.deleteSecret',
        { name: 'GH_TOKEN' },
        { deviceId: owner.device.id }
      )
      expect(ownerDel.status).toBe(200)
    } finally {
      await db.close()
    }
  })

  it('persists { kind: "gondolin" } in WorkspaceEnvDoc and copies it to task-owned subagents', async () => {
    const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context')
    const { createMultiHarnessEnvController } = await import('../server/pi/durable/multiHarnessEnv')
    const { WorkspaceEnvDoc } = await import('../server/pi/durable/remoteEnvManager')
    const docs = new Map<number, { env: unknown }>()
    const fakeHarness = {
      commit: async (
        fn: (tx: { doc: (d: unknown, id: unknown) => Promise<{ env: unknown }> }) => Promise<void>
      ) => {
        await fn({
          doc: async (_d, id) => {
            const num = Number(id)
            const cur = docs.get(num) ?? { env: { kind: 'local' } }
            docs.set(num, cur)
            return cur
          },
        })
      },
    }
    const ctrl = createMultiHarnessEnvController({
      defaultCwd: process.cwd(),
      useLocalDaemon: false,
    })
    try {
      await ctrl.persistWorkspaceEnv(
        fakeHarness as never,
        100,
        '/tmp/ws',
        BACKGROUND_CONTEXT,
        'gondolin'
      )
      expect(docs.get(100)?.env).toEqual({ kind: 'gondolin' })
      expect(ctrl.isGondolin(100)).toBe(true)

      // Fresh controller re-reads persisted WorkspaceEnvDoc (simulating daemon restart).
      // Calling hydrateFromWorkspaceKey before ensureState must NOT downgrade gondolin to local.
      let gondolinAcquireCalls = 0
      const fakePool = {
        acquire: async () => {
          gondolinAcquireCalls += 1
          return {
            backend: 'gondolin-krun' as const,
            exec: () => Object.assign(Promise.resolve({ exitCode: 0 }), { async *output() {} }),
            close: async () => undefined,
          }
        },
        evictConversation: async () => undefined,
        evictAll: async () => undefined,
        closeAll: async () => undefined,
        setReadOnlyResolver: () => undefined,
        getActiveSandboxStatus: () => ({
          active: true,
          backend: 'gondolin-krun' as const,
          scope: 'microvm' as const,
        }),
      }
      const restarted = createMultiHarnessEnvController({
        defaultCwd: process.cwd(),
        useLocalDaemon: false,
        gondolinPool: fakePool,
      })
      restarted.hydrateFromWorkspaceKey(100, '/tmp/ws')
      const read = {
        snapshot: async (doc: unknown, id: unknown) =>
          doc === WorkspaceEnvDoc ? docs.get(Number(id)) : undefined,
      }
      const state = await restarted.ensureState(100, read as never, BACKGROUND_CONTEXT)
      expect(state).toEqual({ kind: 'gondolin' })
      expect(restarted.isGondolin(100)).toBe(true)

      const resolvedEnv = await restarted.resolveHarnessEnv(
        { conversationId: 100 as never, cwd: '/tmp/ws', read: read as never } as never,
        BACKGROUND_CONTEXT
      )
      expect(resolvedEnv).toBeDefined()
      expect(gondolinAcquireCalls).toBe(0) // lazy VM boot until bash exec

      // Task-owned subagent inherits `{ kind: 'gondolin' }` via inheritOnCreate.
      const tx = {
        doc: async (_d: unknown, id: unknown) => {
          const num = Number(id)
          const cur = docs.get(num) ?? { env: { kind: 'local' } }
          docs.set(num, cur)
          return cur
        },
      }
      await restarted.inheritOnCreate(
        tx as never,
        { id: 101, owner: { conversationId: 100 } } as never
      )
      expect(docs.get(101)?.env).toEqual({ kind: 'gondolin' })
      expect(restarted.isGondolin(101)).toBe(true)

      // Branch navigation calling persistWorkspaceEnv without executionBackend must not downgrade gondolin.
      await restarted.persistWorkspaceEnv(fakeHarness as never, 101, '/tmp/ws', BACKGROUND_CONTEXT)
      expect(restarted.isGondolin(101)).toBe(true)
      expect(docs.get(101)?.env).toEqual({ kind: 'gondolin' })
      await restarted.close()
    } finally {
      await ctrl.close()
    }
  })

  it('rejects sessions.create with executionBackend="gondolin" on remote ssh:// workspaces', async () => {
    const methods = buildSessionRpcMethods({
      dataDir: os.tmpdir(),
      version: '0.13.0',
      sessionIndex: {
        listWorkspaces: async () => [{ path: 'ssh://target-1/repo', name: 'repo' }],
      } as never,
      host: {} as never,
      uiEvents: {} as never,
      isControlEnabled: () => true,
      onSessionIndexChanged: () => undefined,
      onNotificationsChanged: async () => undefined,
    })
    const rpc = createRpcDispatcher({
      methods: new Map(methods),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })
    const res = await rpc.dispatch(
      'sessions.create',
      { cwd: 'ssh://target-1/repo', executionBackend: 'gondolin' },
      { deviceId: 1 }
    )
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).toContain('remote_gondolin_unsupported')
  })
})
