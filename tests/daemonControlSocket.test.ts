import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sendControlRequest } from '../daemon/controlClient'
import { controlStatusResultSchema } from '../daemon/controlProtocol'
import { resolveControlSocketPath, startControlSocket } from '../daemon/controlSocket'
import { inspectDaemonLock } from '../daemon/lock'
import { startOpenPiDaemon, type RunningOpenPiDaemon } from '../daemon/runtime'

const dirs: string[] = []
const running: RunningOpenPiDaemon[] = []

function makeDir(prefix = 'openpi-ctl-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function makeKey(dir: string): string {
  const keyFile = path.join(dir, 'master.key')
  fs.writeFileSync(keyFile, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
  if (process.platform !== 'win32') fs.chmodSync(keyFile, 0o600)
  return keyFile
}

afterEach(async () => {
  while (running.length > 0) {
    const d = running.pop()
    if (d) await d.stop().catch(() => undefined)
  }
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/controlSocket', () => {
  it('degrades cleanly on win32', async () => {
    const dataDir = makeDir()
    expect(resolveControlSocketPath(dataDir, { platform: 'win32' })).toBeNull()
    const res = await sendControlRequest(
      path.join(dataDir, 'ctl.sock'),
      { op: 'status' },
      { platform: 'win32' }
    )
    expect(res.kind).toBe('unavailable')
  })

  it('enforces directory permissions and macOS 103-byte path limit with XDG_RUNTIME_DIR fallback', () => {
    if (process.platform === 'win32') return
    const dataDir = makeDir()
    fs.chmodSync(dataDir, 0o755)
    // Accepts user-owned 0755 dir and creates private 0700 run/ subdir.
    const sock = resolveControlSocketPath(dataDir, { env: {} })
    expect(sock).toBe(path.join(dataDir, 'run', 'ctl.sock'))
    expect(fs.statSync(path.join(dataDir, 'run')).mode & 0o777).toBe(0o700)

    // Rejects group/world-writable dataDir.
    fs.chmodSync(dataDir, 0o777)
    expect(() => resolveControlSocketPath(dataDir, { env: {} })).toThrow(/unsafe permissions/i)
    fs.chmodSync(dataDir, 0o700)

    // Long path throws without XDG_RUNTIME_DIR, falls back when XDG_RUNTIME_DIR is 0700.
    const deep = path.join(dataDir, 'a'.repeat(50), 'b'.repeat(50))
    fs.mkdirSync(deep, { recursive: true, mode: 0o700 })
    expect(() => resolveControlSocketPath(deep, { env: {} })).toThrow(/103 bytes/)
    const xdg = makeDir('op-xdg-')
    fs.chmodSync(xdg, 0o700)
    const fallback = resolveControlSocketPath(deep, { env: { XDG_RUNTIME_DIR: xdg } })
    expect(fallback).toContain(path.join(xdg, 'openpi'))
    expect(Buffer.byteLength(fallback ?? '', 'utf8')).toBeLessThanOrEqual(103)
  })

  it('flushes stop reply before onStop and rejects unsafe socket permissions', async () => {
    if (process.platform === 'win32') return
    const dataDir = makeDir()
    const socketPath = resolveControlSocketPath(dataDir, { env: {} })
    if (!socketPath) throw new Error('expected socket path')
    let stopCalled = false
    const ctl = await startControlSocket({
      socketPath,
      handleRequest: async (req) => {
        if (req.op === 'stop') return { ok: true, result: { stopping: true } }
        return { ok: true, result: { echo: req.op } }
      },
      onStop: () => {
        stopCalled = true
      },
    })
    try {
      expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600)
      const stopRes = await sendControlRequest(socketPath, { op: 'stop' })
      expect(stopRes).toEqual({ kind: 'ok', result: { stopping: true } })
      await new Promise((r) => setTimeout(r, 20))
      expect(stopCalled).toBe(true)

      fs.chmodSync(socketPath, 0o644)
      const denied = await sendControlRequest(socketPath, { op: 'pair' })
      expect(denied.kind).toBe('unavailable')
      expect(denied.kind === 'unavailable' ? denied.reason : '').toMatch(/chmod 600/)
    } finally {
      await ctl.stop()
    }
  })

  it('wires control socket through startOpenPiDaemon without leaking tokenHash', async () => {
    if (process.platform === 'win32') return
    const dataDir = makeDir()
    const wsDir = makeDir('openpi-ctl-ws-')
    const keyFile = makeKey(dataDir)
    const daemon = await startOpenPiDaemon({
      dataDir,
      port: 0,
      controlEnabled: true,
      env: { OPENPI_KEY_FILE: keyFile, HOME: dataDir },
      log: () => undefined,
    })
    running.push(daemon)
    expect(daemon.controlSocketPath).toBeTruthy()
    const sock = daemon.controlSocketPath ?? ''

    const lock = inspectDaemonLock(dataDir)
    expect(lock.status).toBe('live')
    if (lock.status === 'live') {
      expect(lock.info.state).toBe('running')
      expect(lock.info.controlSocketPath).toBe(sock)
    }

    const status = await sendControlRequest(sock, { op: 'status' })
    expect(status.kind).toBe('ok')
    if (status.kind === 'ok') {
      const parsedStatus = controlStatusResultSchema.parse(status.result)
      expect(parsedStatus.metrics).toBeDefined()
      expect(parsedStatus.metrics?.rssBytes).toBeGreaterThan(0)
      expect(parsedStatus.metrics?.sqliteBytes).toBeGreaterThan(0)
      expect(parsedStatus.metrics?.sseClients).toBe(0)
      expect(parsedStatus.metrics?.ptySessions).toBe(0)
    }
    const pair = await sendControlRequest(sock, { op: 'pair' })
    expect(pair.kind).toBe('ok')
    const pairCode =
      pair.kind === 'ok' && typeof pair.result === 'object' && pair.result && 'code' in pair.result
        ? String(pair.result.code)
        : ''
    expect(pairCode).toMatch(/^\d{6}$/)

    const paired = await daemon.auth.pair(pairCode, 'test-phone', '127.0.0.1')
    expect(paired.ok).toBe(true)
    const devices = await sendControlRequest(sock, { op: 'devices.list' })
    expect(devices.kind).toBe('ok')
    const serialized = JSON.stringify(devices.kind === 'ok' ? devices.result : [])
    expect(serialized).toContain('test-phone')
    expect(serialized).not.toContain('tokenHash')

    const addWs = await sendControlRequest(sock, { op: 'workspace.add', path: wsDir })
    expect(addWs.kind).toBe('ok')
    const listWs = await sendControlRequest(sock, { op: 'workspace.list' })
    expect(listWs.kind).toBe('ok')
    expect(JSON.stringify(listWs.kind === 'ok' ? listWs.result : [])).toContain(
      fs.realpathSync.native(wsDir)
    )

    if (paired.ok) {
      const revoked = await sendControlRequest(sock, {
        op: 'devices.revoke',
        deviceId: paired.device.id,
      })
      expect(revoked.kind).toBe('ok')
      expect(await daemon.auth.isDeviceActive(paired.device.id)).toBe(false)
    }

    await daemon.stop()
    running.pop()
    expect(fs.existsSync(sock)).toBe(false)
    expect(inspectDaemonLock(dataDir).status).toBe('absent')
  })
})
