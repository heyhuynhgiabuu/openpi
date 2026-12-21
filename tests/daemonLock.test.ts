import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireDaemonLock,
  DaemonLockConflictError,
  daemonLockPath,
  inspectDaemonLock,
  readDaemonLock,
} from '../daemon/lock'

const dirs: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-lock-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/lock', () => {
  it('acquires exclusively, updates atomically, and releases cleanly', () => {
    const dir = makeDir()
    const lock = acquireDaemonLock(dir, { version: '0.11.1', host: '127.0.0.1', port: 0 })
    expect(lock.lockPath).toBe(daemonLockPath(dir))
    expect(readDaemonLock(dir)).toMatchObject({
      pid: process.pid,
      version: '0.11.1',
      host: '127.0.0.1',
      port: 0,
    })
    expect(inspectDaemonLock(dir).status).toBe('live')

    lock.update({ port: 9123 })
    expect(readDaemonLock(dir)?.port).toBe(9123)

    // Second acquire against a live PID fails closed with DaemonLockConflictError.
    expect(() => acquireDaemonLock(dir, { version: '0.11.1' })).toThrow(DaemonLockConflictError)

    lock.release()
    expect(fs.existsSync(lock.lockPath)).toBe(false)
    expect(inspectDaemonLock(dir).status).toBe('absent')
    // Idempotent release is safe.
    lock.release()
  })

  it('reclaims a stale lock whose PID is dead and never unlinks a newer owner on release', () => {
    const dir = makeDir()
    const deadLock = {
      pid: 999999,
      startedAt: '2026-01-01T00:00:00.000Z',
      instanceId: 'dead-instance',
      version: '0.11.0',
    }
    fs.writeFileSync(daemonLockPath(dir), JSON.stringify(deadLock), { mode: 0o600 })
    expect(inspectDaemonLock(dir, { isPidAlive: () => false }).status).toBe('stale')

    const lockA = acquireDaemonLock(dir, { version: '0.11.1' }, { isPidAlive: () => false })
    expect(readDaemonLock(dir)?.instanceId).toBe(lockA.info.instanceId)

    // Replace lockfile with another owner's metadata; lockA.release() must preserve it.
    const newer = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      instanceId: 'newer-owner',
      version: '0.11.2',
    }
    fs.writeFileSync(daemonLockPath(dir), JSON.stringify(newer), { mode: 0o600 })
    lockA.release()
    expect(readDaemonLock(dir)?.instanceId).toBe('newer-owner')
  })

  it('treats EPERM / live PID check strictly as occupied', () => {
    const dir = makeDir()
    fs.writeFileSync(
      daemonLockPath(dir),
      JSON.stringify({
        pid: 42,
        startedAt: new Date().toISOString(),
        instanceId: 'other-uid',
        version: '0.11.1',
      }),
      { mode: 0o600 }
    )
    expect(() => acquireDaemonLock(dir, { version: '0.11.1' }, { isPidAlive: () => true })).toThrow(
      DaemonLockConflictError
    )
  })

  it('recovers from a corrupt lockfile on the first acquire call', () => {
    const dir = makeDir()
    fs.writeFileSync(daemonLockPath(dir), '{not-valid-json', { mode: 0o600 })
    const lock = acquireDaemonLock(dir, { version: '0.11.1' })
    expect(readDaemonLock(dir)?.instanceId).toBe(lock.info.instanceId)
    lock.release()
  })
})
