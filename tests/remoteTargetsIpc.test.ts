import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/lib/ipc'
import { HostKeyChangedError, HostKeyUnknownError } from '../electron/pi/durable/remoteEnvManager'
import { registerRemoteTargetsIpc } from '../electron/ipc/remoteTargets'
import { createRemoteTargetStore, toSshTargetConfig } from '../electron/session/remoteTargetStore'
import { runMigrations } from '../electron/session/sessionMigration'

const sshMocks = vi.hoisted(() => ({
  scanHostKey: vi.fn(),
  acceptHostKey: vi.fn(),
  forgetHostKey: vi.fn(async () => undefined),
  detectPlatform: vi.fn(),
}))

vi.mock('../electron/pi/durable/remoteEnvManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/pi/durable/remoteEnvManager')>()
  return {
    ...actual,
    scanHostKey: sshMocks.scanHostKey,
    acceptHostKey: sshMocks.acceptHostKey,
    forgetHostKey: sshMocks.forgetHostKey,
    detectPlatform: sshMocks.detectPlatform,
  }
})

type Handler = (event: unknown, raw?: unknown) => Promise<unknown>

describe('registerRemoteTargetsIpc', () => {
  let db: SqliteDatabase
  let tempDir: string
  let knownHostsFile: string
  let handlers: Map<string, Handler>
  let evictRemoteTarget: ReturnType<typeof vi.fn>
  let refreshSessionIndex: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    vi.clearAllMocks()
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-ipc-'))
    knownHostsFile = path.join(tempDir, 'ssh_known_hosts')
    db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const store = createRemoteTargetStore(db, knownHostsFile)
    handlers = new Map()
    evictRemoteTarget = vi.fn()
    refreshSessionIndex = vi.fn(async () => undefined)
    const fakeIpc = {
      handle: (channel: string, fn: Handler) => {
        handlers.set(channel, fn)
      },
    }
    registerRemoteTargetsIpc({
      ipcMain: fakeIpc as unknown as IpcMain,
      getRemoteTargetStore: () => store,
      getDurableMainHost: () =>
        ({ evictRemoteTarget }) as unknown as Parameters<
          typeof registerRemoteTargetsIpc
        >[0]['getDurableMainHost'] extends () => infer R
          ? R
          : never,
      refreshSessionIndex: refreshSessionIndex as unknown as () => Promise<void>,
    })
  })

  afterEach(async () => {
    await db.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  const invoke = (channel: string, payload?: unknown) => {
    const fn = handlers.get(channel)
    if (!fn) throw new Error(`Missing handler for ${channel}`)
    return fn({}, payload)
  }

  it('enforces TOFU gating, classifies HostKeyChanged/Unknown errors, and evicts on changes', async () => {
    const saved = (await invoke(IPC.SAVE_REMOTE_TARGET, {
      label: 'Devbox',
      host: 'dev.example.com',
      user: 'ubuntu',
      identityFile: '~/.ssh/id_ed25519',
      configFile: '~/.ssh/config',
    })) as { id: string; hostKeyAlias: string; hostKeyTrusted: boolean }

    expect(saved.hostKeyTrusted).toBe(false)
    expect(evictRemoteTarget).toHaveBeenCalledWith(saved.id)

    // Untrusted target fails closed on test and add workspace.
    const untrustedTest = await invoke(IPC.TEST_SSH_TARGET, { id: saved.id })
    expect(untrustedTest).toMatchObject({ ok: false, hostKeyStatus: 'unknown' })
    await expect(
      invoke(IPC.ADD_REMOTE_WORKSPACE, { targetId: saved.id, remoteCwd: '/srv/app' })
    ).rejects.toThrow(/trust the SSH host key/i)

    // Scan and accept host key.
    sshMocks.scanHostKey.mockResolvedValueOnce({
      lines: [`${saved.hostKeyAlias} ssh-ed25519 AAAAC3Nza`],
      fingerprints: ['256 SHA256:abc123 dev.example.com (ED25519)'],
    })
    sshMocks.acceptHostKey.mockImplementationOnce(async () => {
      fs.writeFileSync(knownHostsFile, `${saved.hostKeyAlias} ssh-ed25519 AAAAC3Nza\n`)
    })

    const scanned = await invoke(IPC.SCAN_SSH_HOST_KEY, { id: saved.id })
    expect(scanned).toMatchObject({ alreadyTrusted: false, targetId: saved.id })

    const accepted = (await invoke(IPC.ACCEPT_SSH_HOST_KEY, {
      id: saved.id,
      lines: [`${saved.hostKeyAlias} ssh-ed25519 AAAAC3Nza`],
    })) as { hostKeyTrusted: boolean }
    expect(accepted.hostKeyTrusted).toBe(true)

    // HostKeyChangedError and HostKeyUnknownError are classified via instanceof.
    sshMocks.detectPlatform.mockRejectedValueOnce(new HostKeyChangedError('changed'))
    expect(await invoke(IPC.TEST_SSH_TARGET, { id: saved.id })).toMatchObject({
      ok: false,
      hostKeyStatus: 'changed',
    })
    sshMocks.detectPlatform.mockRejectedValueOnce(new HostKeyUnknownError('unknown'))
    expect(await invoke(IPC.TEST_SSH_TARGET, { id: saved.id })).toMatchObject({
      ok: false,
      hostKeyStatus: 'unknown',
    })

    // Successful test persists platform & allows opening workspace.
    sshMocks.detectPlatform.mockResolvedValueOnce({
      platform: 'linux',
      arch: 'x64',
      home: '/home/ubuntu',
      warnings: [],
    })
    expect(await invoke(IPC.TEST_SSH_TARGET, { id: saved.id })).toMatchObject({
      ok: true,
      hostKeyStatus: 'trusted',
    })
    const added = await invoke(IPC.ADD_REMOTE_WORKSPACE, {
      targetId: saved.id,
      remoteCwd: '~/project',
    })
    expect(added).toMatchObject({ displayName: 'project' })
    expect(refreshSessionIndex).toHaveBeenCalledTimes(1)

    // Changing endpoint clears detectedPlatform and forgets host key.
    const edited = (await invoke(IPC.SAVE_REMOTE_TARGET, {
      id: saved.id,
      label: 'Devbox',
      host: 'other.example.com',
      user: 'ubuntu',
    })) as { detectedPlatform: unknown }
    expect(edited.detectedPlatform).toBeNull()
    expect(sshMocks.forgetHostKey).toHaveBeenCalledTimes(1)
  })

  it('expands leading ~/ on identityFile and configFile in toSshTargetConfig', async () => {
    const store = createRemoteTargetStore(db, knownHostsFile)
    const saved = await store.saveTarget({
      label: 'Tilde',
      host: 'box.lan',
      identityFile: '~/.ssh/id_test',
      configFile: '~/.ssh/custom_config',
    })
    const cfg = toSshTargetConfig(saved, knownHostsFile)
    expect(cfg.identityFile).toBe(path.join(os.homedir(), '.ssh/id_test'))
    expect(cfg.configFile).toBe(path.join(os.homedir(), '.ssh/custom_config'))
  })
})
