import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildRemoteTargetRpcMethods } from '../daemon/rpc/remoteTargetMethods'
import { buildSessionRpcMethods } from '../daemon/rpc/sessionMethods'
import { resolveAuthorizedCwd } from '../daemon/rpc/authorizedCwd'
import type { DaemonUiEventController } from '../daemon/runtimeUiEvents'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import { isHostKeyTrusted } from '../electron/session/remoteTargetService'
import { createRemoteTargetStore } from '../electron/session/remoteTargetStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'

const envMocks = vi.hoisted(() => ({
  scanHostKey: vi.fn(),
  acceptHostKey: vi.fn(),
  forgetHostKey: vi.fn(),
  detectPlatform: vi.fn(),
}))

vi.mock('../electron/pi/durable/remoteEnvManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/pi/durable/remoteEnvManager')>()
  return {
    ...actual,
    scanHostKey: envMocks.scanHostKey,
    acceptHostKey: envMocks.acceptHostKey,
    forgetHostKey: envMocks.forgetHostKey,
    detectPlatform: envMocks.detectPlatform,
  }
})

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('daemon SSH remote targets RPC & workspace guards', () => {
  beforeEach(() => vi.clearAllMocks())

  it('enforces controlEnabled, configFile/identityFile/id guards, fail-closed forgetHostKey, abort signal, symlink-safe known_hosts, and registered ssh: keys', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-sshrpc-')))
    tempDirs.push(root)
    const fakeHome = path.join(root, 'home')
    const sshDir = path.join(fakeHome, '.ssh')
    fs.mkdirSync(sshDir, { recursive: true })
    const validKey = path.join(sshDir, 'id_ed25519')
    const outsideKey = path.join(root, 'outside_key')
    fs.writeFileSync(validKey, 'dummy-key')
    fs.writeFileSync(outsideKey, 'outside')
    const symlinkKey = path.join(sshDir, 'link_key')
    if (process.platform !== 'win32') fs.symlinkSync(outsideKey, symlinkKey)

    const knownHosts = path.join(root, 'ssh_known_hosts')
    const db: UnifiedDatabase = await openUnifiedDatabase(path.join(root, 'openpi.sqlite'))
    try {
      const sessionIndex = await SessionIndexStore.open(db.db)
      const remoteTargetStore = createRemoteTargetStore(db.db, knownHosts)
      const evictRemoteTarget = vi.fn()
      const onSessionIndexChanged = vi.fn()
      let controlEnabled = false

      const host = {
        evictRemoteTarget,
        createBackgroundConversation: vi.fn(async ({ cwd }: { cwd: string }) => ({
          conversationId: 1,
          path: 'durable://1',
          cwd,
          model: { provider: 'p', modelId: 'm' },
          thinkingLevel: 'off',
        })),
      } as unknown as DurableMainHost

      const rpc = createRpcDispatcher({
        methods: new Map([
          ...buildRemoteTargetRpcMethods({
            remoteTargetStore,
            host,
            onSessionIndexChanged,
            sshHomeDir: fakeHome,
          }),
          ...buildSessionRpcMethods({
            dataDir: root,
            version: '0.0.0',
            sessionIndex,
            host,
            uiEvents: {} as DaemonUiEventController,
            isControlEnabled: () => controlEnabled,
            onSessionIndexChanged,
            onNotificationsChanged: async () => undefined,
          }),
        ]),
        isControlEnabled: () => controlEnabled,
      })

      // list works read-only; mutating methods require controlEnabled.
      expect((await rpc.dispatch('remoteTargets.list', {}, { deviceId: 1 })).status).toBe(200)
      expect(
        (
          await rpc.dispatch(
            'remoteTargets.save',
            { host: 'box.test', label: 'Box' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(403)

      controlEnabled = true
      // Security guards on save.
      expect(
        (
          await rpc.dispatch(
            'remoteTargets.save',
            { host: 'box.test', label: 'Box', configFile: '/tmp/evil.cfg' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(403)
      expect(
        (
          await rpc.dispatch(
            'remoteTargets.save',
            { host: 'box.test', label: 'Box', identityFile: outsideKey },
            { deviceId: 1 }
          )
        ).status
      ).toBe(403)
      if (process.platform !== 'win32') {
        expect(
          (
            await rpc.dispatch(
              'remoteTargets.save',
              { host: 'box.test', label: 'Box', identityFile: symlinkKey },
              { deviceId: 1 }
            )
          ).status
        ).toBe(403)
      }
      expect(
        (
          await rpc.dispatch(
            'remoteTargets.save',
            { id: 'a.b', host: 'box.test', label: 'Box' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(400)
      expect(
        (
          await rpc.dispatch(
            'remoteTargets.save',
            { id: 'nonexistent', host: 'box.test', label: 'Box' },
            { deviceId: 1 }
          )
        ).status
      ).toBe(404)

      // Valid save with real file under ~/.ssh.
      const savedRes = await rpc.dispatch(
        'remoteTargets.save',
        { host: 'box.test', label: 'Box', identityFile: validKey },
        { deviceId: 1 }
      )
      expect(savedRes.status).toBe(200)
      const saved = (savedRes.body as { data: { id: string; hostKeyAlias: string } }).data

      // acceptHostKey bounds line count.
      expect(
        (
          await rpc.dispatch(
            'remoteTargets.acceptHostKey',
            { id: saved.id, lines: Array.from({ length: 17 }, () => 'k') },
            { deviceId: 1 }
          )
        ).status
      ).toBe(400)

      // isHostKeyTrusted: tab delimiter, # comments, no prefix match, reject symlink.
      fs.writeFileSync(
        knownHosts,
        `# ${saved.hostKeyAlias} ssh-ed25519 AAAA\n${saved.hostKeyAlias}-other ssh-ed25519 BBBB\n`
      )
      expect(isHostKeyTrusted(knownHosts, saved.hostKeyAlias)).toBe(false)
      fs.writeFileSync(knownHosts, `${saved.hostKeyAlias}\tssh-ed25519\tCCCC\n`)
      expect(isHostKeyTrusted(knownHosts, saved.hostKeyAlias)).toBe(true)
      if (process.platform !== 'win32') {
        const linkHosts = path.join(root, 'link_known_hosts')
        fs.symlinkSync(knownHosts, linkHosts)
        expect(isHostKeyTrusted(linkHosts, saved.hostKeyAlias)).toBe(false)
      }

      // test passes AbortSignal and maps TimeoutError cleanly.
      let receivedSignal: AbortSignal | undefined
      envMocks.detectPlatform.mockImplementationOnce(
        async (_cfg: unknown, signal?: AbortSignal) => {
          receivedSignal = signal
          const err = new Error('aborted')
          err.name = 'TimeoutError'
          throw err
        }
      )
      const testRes = await rpc.dispatch('remoteTargets.test', { id: saved.id }, { deviceId: 1 })
      expect(receivedSignal).toBeDefined()
      expect((testRes.body as { data: { ok: boolean; error: string } }).data).toEqual({
        ok: false,
        error: 'SSH connection check timed out.',
      })

      // addWorkspace registers ssh: key, fires onSessionIndexChanged, unblocks sessions.create, keeps authorizedCwd blocked.
      const wsRes = await rpc.dispatch(
        'remoteTargets.addWorkspace',
        { targetId: saved.id, remoteCwd: '/srv/app' },
        { deviceId: 1 }
      )
      expect(wsRes.status).toBe(200)
      const workspaceKey = (wsRes.body as { data: { workspaceKey: string } }).data.workspaceKey
      expect(onSessionIndexChanged).toHaveBeenCalled()
      expect(
        (await rpc.dispatch('sessions.create', { cwd: workspaceKey }, { deviceId: 1 })).status
      ).toBe(200)
      expect(
        (await rpc.dispatch('sessions.create', { cwd: 'ssh://other/srv/app' }, { deviceId: 1 }))
          .status
      ).toBe(403)
      await expect(
        resolveAuthorizedCwd({ dataDir: root, sessionIndex }, workspaceKey)
      ).rejects.toThrow()

      // Endpoint change fails closed when forgetHostKey throws.
      envMocks.forgetHostKey.mockRejectedValueOnce(new Error('known_hosts busy'))
      const failSave = await rpc.dispatch(
        'remoteTargets.save',
        { id: saved.id, host: 'box2.test', label: 'Box' },
        { deviceId: 1 }
      )
      expect(failSave.status).toBe(500)
      expect(evictRemoteTarget).toHaveBeenCalledWith(saved.id)
      expect((await remoteTargetStore.getTarget(saved.id))?.host).toBe('box.test')
    } finally {
      await db.close()
    }
  })
})
