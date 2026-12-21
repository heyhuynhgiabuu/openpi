import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDaemonCliArgs } from '../daemon/cliArgs'
import {
  ensureLocalAttachToken,
  localAttachTokenPath,
  readLocalAttachTokenFile,
  removeLocalAttachTokenFile,
} from '../daemon/localAttach'
import { startOpenPiDaemon } from '../daemon/runtime'
import { hashDeviceToken, RemoteDeviceStore } from '../electron/remote/devices'

const cleanDirs: string[] = []
const activeStops: Array<() => Promise<void>> = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeStops.length > 0) await activeStops.pop()?.()
  while (cleanDirs.length > 0) {
    const dir = cleanDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('daemon local attach token', () => {
  it('rejects --local-attach-token without --socket in CLI args and runtime', async () => {
    expect(() => parseDaemonCliArgs(['--local-attach-token'])).toThrow(/requires --socket/i)
    expect(
      parseDaemonCliArgs(['--socket', '/tmp/openpi.sock', '--local-attach-token']).localAttachToken
    ).toBe(true)

    const dataDir = makeTempDir('openpi-local-tcp-')
    await expect(
      startOpenPiDaemon({
        dataDir,
        host: '127.0.0.1',
        port: 0,
        localAttachToken: true,
        env: {},
        log: () => undefined,
      })
    ).rejects.toThrow(/Unix domain socket/i)
  })

  it('mints 0600 token, reuses active remote_devices row across restarts, and unlinks on revoke', async () => {
    const dataDir = makeTempDir('openpi-local-tok-')
    const db = await openNodeSqliteDatabase(':memory:')
    const deviceStore = await RemoteDeviceStore.open(db)
    try {
      const first = await ensureLocalAttachToken({ dataDir, deviceStore })
      const tokenPath = localAttachTokenPath(dataDir)
      expect(first.tokenPath).toBe(tokenPath)
      if (process.platform !== 'win32') {
        expect(fs.lstatSync(tokenPath).mode & 0o777).toBe(0o600)
      }
      const token = readLocalAttachTokenFile(tokenPath)
      expect(token).toBeTruthy()
      const row = await deviceStore.findActiveByHash(hashDeviceToken(token ?? ''))
      expect(row?.id).toBe(first.deviceId)

      // Restart reuses the exact same row and token without bloating remote_devices.
      const second = await ensureLocalAttachToken({ dataDir, deviceStore })
      expect(second.deviceId).toBe(first.deviceId)
      expect(readLocalAttachTokenFile(tokenPath)).toBe(token)
      expect(await deviceStore.list()).toHaveLength(1)

      // Revoking removes the active row; next ensure rotates to a fresh row + token.
      await deviceStore.revoke(first.deviceId, new Date())
      const third = await ensureLocalAttachToken({ dataDir, deviceStore })
      expect(third.deviceId).not.toBe(first.deviceId)
      expect(readLocalAttachTokenFile(tokenPath)).not.toBe(token)

      removeLocalAttachTokenFile(tokenPath)
      expect(readLocalAttachTokenFile(tokenPath)).toBeNull()
    } finally {
      await db.close()
    }
  })

  it('rejects symlink and group/world-readable token files', async () => {
    if (process.platform === 'win32') return
    const dataDir = makeTempDir('openpi-local-bad-')
    const tokenPath = localAttachTokenPath(dataDir)
    const decoy = path.join(dataDir, 'decoy.txt')
    fs.writeFileSync(decoy, 'A'.repeat(40), { mode: 0o600 })
    fs.symlinkSync(decoy, tokenPath)
    expect(() => readLocalAttachTokenFile(tokenPath)).toThrow(/regular file/i)
    removeLocalAttachTokenFile(tokenPath)
    // removeLocalAttachTokenFile must never delete a symlink target or symlink itself.
    expect(fs.existsSync(decoy)).toBe(true)
    fs.unlinkSync(tokenPath)

    fs.writeFileSync(tokenPath, `${'B'.repeat(40)}\n`, { mode: 0o644 })
    expect(() => readLocalAttachTokenFile(tokenPath)).toThrow(/600/)
  })

  it('unlinks local-attach.token when the attached device is revoked on a running Unix-socket daemon', async () => {
    if (process.platform === 'win32') return
    const dataDir = makeTempDir('openpi-local-daemon-')
    const socketPath = path.join(dataDir, 'openpi.sock')
    const daemon = await startOpenPiDaemon({
      dataDir,
      socketPath,
      localAttachToken: true,
      env: {},
      log: () => undefined,
    })
    activeStops.push(() => daemon.stop())

    const tokenPath = localAttachTokenPath(dataDir)
    const token = readLocalAttachTokenFile(tokenPath)
    expect(token).toBeTruthy()
    const authed = await daemon.auth.verify(token ?? '')
    expect(authed?.id).toBeTypeOf('number')

    const revoked = await daemon.auth.revokeDevice(authed?.id ?? -1)
    expect(revoked).toBe(true)
    expect(fs.existsSync(tokenPath)).toBe(false)
  })

  it('revokes newly inserted row if atomic token file write fails', async () => {
    const dataDir = makeTempDir('openpi-local-orphan-')
    const db = await openNodeSqliteDatabase(':memory:')
    const deviceStore = await RemoteDeviceStore.open(db)
    const tokenPath = localAttachTokenPath(dataDir)
    const origRename = fs.renameSync
    try {
      Object.assign(fs, {
        renameSync: () => {
          throw new Error('simulated ENOSPC')
        },
      })
      await expect(ensureLocalAttachToken({ dataDir, deviceStore })).rejects.toThrow(
        /simulated ENOSPC/
      )
      const rows = await deviceStore.list()
      expect(rows).toHaveLength(1)
      expect(rows.every((r) => r.revokedAt !== null)).toBe(true)
      expect(fs.existsSync(tokenPath)).toBe(false)
    } finally {
      Object.assign(fs, { renameSync: origRename })
      await db.close()
    }
  })
})
