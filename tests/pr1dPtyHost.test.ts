import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { buildPtyHostEnv, createDetachedPtyBroker } from '../daemon/ptyHostClient'
import type { PtyBroker } from '../daemon/ptyHostProtocol'
import { PtyWsServer } from '../daemon/ptyWs'
import { PtyRingBuffer } from '../daemon/ptyRingBuffer'
import { createLocalPtyBroker } from '../daemon/ptyRegistry'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildPtyRpcMethods } from '../daemon/rpc/ptyMethods'
import { resolvePtyHostSocketPath } from '../daemon/ptySocketPath'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { cleanupPtyHostTestBundles, ensurePtyHostTestBundle } from './ptyHostTestBundle'

const nodeRequire = createRequire(import.meta.url)
const WebSocket = nodeRequire('ws') as typeof import('ws').default

const tempDirs: string[] = []
const openDbs: UnifiedDatabase[] = []
const brokersToKill: Array<{ broker: PtyBroker; ids: string[] }> = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  cleanupPtyHostTestBundles()
})

afterEach(async () => {
  for (const item of brokersToKill.splice(0)) {
    for (const id of item.ids) await item.broker.kill(id).catch(() => undefined)
    await item.broker.disconnect().catch(() => undefined)
  }
  while (openDbs.length > 0) await openDbs.pop()?.close()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 1d detached pty-host', () => {
  it('bounds PtyRingBuffer to maxBytes without splitting UTF-16 surrogate pairs', () => {
    const buf = new PtyRingBuffer(16)
    buf.push('hello')
    expect(buf.snapshot()).toBe('hello')
    buf.push('😀😀😀😀😀')
    expect(buf.byteLength()).toBeLessThanOrEqual(16)
    const snap = buf.snapshot()
    const first = snap.charCodeAt(0)
    const last = snap.charCodeAt(snap.length - 1)
    expect(first < 0xdc00 || first > 0xdfff).toBe(true)
    expect(last < 0xd800 || last > 0xdbff).toBe(true)
    expect(snap).toContain('😀')
    buf.clear()
    expect(buf.byteLength()).toBe(0)
    expect(buf.snapshot()).toBe('')
  })

  it('allowlists pty-host env and strips secrets, and keeps pty-host bundle zero-SQLite/zero-Pi', async () => {
    const env = buildPtyHostEnv('/tmp/pty.sock', {
      PATH: '/usr/bin',
      HOME: '/home/u',
      LC_ALL: 'en_US.UTF-8',
      COCA_SHELL: '/bin/sh',
      COCA_MASTER_KEY: 'top-secret',
      COCA_KEY_FILE: '/tmp/key',
      OPENPI_TOKEN: 'legacy-secret',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
    })
    expect(env.COCA_PTY_HOST_SOCKET).toBe('/tmp/pty.sock')
    expect(env.PATH).toBe('/usr/bin')
    expect(env.LC_ALL).toBe('en_US.UTF-8')
    expect(env.COCA_SHELL).toBe('/bin/sh')
    expect(env.COCA_MASTER_KEY).toBeUndefined()
    expect(env.COCA_KEY_FILE).toBeUndefined()
    expect(env.OPENPI_TOKEN).toBeUndefined()
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined()

    const bundlePath = await ensurePtyHostTestBundle()
    const code = fs.readFileSync(bundlePath, 'utf8')
    expect(code).not.toContain('node:sqlite')
    expect(code).not.toContain('better-sqlite3')
    expect(code).not.toContain('@earendil-works/pi-durable')
    expect(code).not.toContain('@earendil-works/pi-env')
    expect(code).not.toContain('simple-git')
  })

  it.skipIf(process.platform === 'win32')(
    'survives daemon broker disconnect with intact 0700/0600 socket and scrollback, without leaking COCA_MASTER_KEY',
    async () => {
      const dataDir = makeTempDir('coca-ph-')
      const wsDir = makeTempDir('coca-ph-ws-')
      fs.chmodSync(dataDir, 0o700)
      const socketPath = resolvePtyHostSocketPath(dataDir, { createDir: true })
      if (!socketPath) throw new Error('expected POSIX socket path')
      const scriptPath = await ensurePtyHostTestBundle()

      const prevMaster = process.env.COCA_MASTER_KEY
      const prevShell = process.env.COCA_SHELL
      process.env.COCA_MASTER_KEY = 'MUST_NOT_LEAK_1D'
      process.env.COCA_SHELL = '/bin/sh'
      try {
        const broker1 = createDetachedPtyBroker({
          dataDir,
          socketPath,
          ptyHostScriptPath: scriptPath,
          idleExitMs: 500,
          allowLocalFallback: false,
        })
        const info = await broker1.create({ cwd: wsDir, cols: 80, rows: 24 })
        brokersToKill.push({ broker: broker1, ids: [info.id] })
        expect((fs.statSync(path.dirname(socketPath)).mode & 0o077) === 0).toBe(true)
        expect((fs.statSync(socketPath).mode & 0o077) === 0).toBe(true)

        const att1 = await broker1.attach(info.id)
        expect(att1).not.toBeNull()
        let out1 = ''
        att1?.onData((d) => {
          out1 += d
        })
        att1?.write(
          'echo COCA_PTY_SURVIVES_1D; echo KEY=${COCA_MASTER_KEY:-ABSENT}; echo SH=${COCA_SHELL:-ABSENT}\r'
        )
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(`timeout waiting output: ${out1}`)), 8_000)
          const iv = setInterval(() => {
            if (
              out1.includes('COCA_PTY_SURVIVES_1D') &&
              out1.includes('KEY=ABSENT') &&
              out1.includes('SH=ABSENT')
            ) {
              clearTimeout(t)
              clearInterval(iv)
              resolve()
            }
          }, 50)
        })
        expect(out1).not.toContain('MUST_NOT_LEAK_1D')
        att1?.detach()
        await broker1.disconnect()

        // New broker simulates daemon restart reconnecting to surviving detached pty-host.
        const broker2 = createDetachedPtyBroker({
          dataDir,
          socketPath,
          ptyHostScriptPath: scriptPath,
          idleExitMs: 500,
          allowLocalFallback: false,
        })
        brokersToKill.push({ broker: broker2, ids: [info.id] })
        const list = await broker2.list()
        expect(list.some((p) => p.id === info.id && p.alive)).toBe(true)
        const att2a = await broker2.attach(info.id)
        const pendingB = broker2.attach(info.id)
        // Detach A synchronously while B's attach is still in flight.
        att2a?.detach()
        const att2b = await pendingB
        expect(att2a?.scrollback).toContain('COCA_PTY_SURVIVES_1D')
        expect(att2b?.scrollback).toContain('COCA_PTY_SURVIVES_1D')
        let out2 = ''
        att2b?.onData((d) => {
          out2 += d
        })
        att2b?.write('echo SECOND_1D\r')
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(`timeout waiting SECOND_1D: ${out2}`)), 8_000)
          const iv = setInterval(() => {
            if (out2.includes('SECOND_1D')) {
              clearTimeout(t)
              clearInterval(iv)
              resolve()
            }
          }, 50)
        })
        att2b?.detach()
        expect(await broker2.kill(info.id)).toBe(true)
        await broker2.disconnect()
      } finally {
        if (prevMaster === undefined) delete process.env.COCA_MASTER_KEY
        else process.env.COCA_MASTER_KEY = prevMaster
        if (prevShell === undefined) delete process.env.COCA_SHELL
        else process.env.COCA_SHELL = prevShell
      }
    },
    20_000
  )

  it('enforces viewer 403 on pty.* RPCs, ptyId ticket mismatch 403, and single-use replay 401 on attach WS', async () => {
    const root = makeTempDir('coca-pty-auth-')
    const wsDir = makeTempDir('coca-pty-auth-ws-')
    const db = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
    openDbs.push(db)
    const sessionIndex = await SessionIndexStore.open(db.db)
    await sessionIndex.upsertWorkspace(wsDir)
    const broker = createLocalPtyBroker(() => ({
      write: () => undefined,
      resize: () => undefined,
      pause: () => undefined,
      resume: () => undefined,
      kill: () => undefined,
      onData: () => () => undefined,
      onExit: () => () => undefined,
    }))
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildPtyRpcMethods({
          getCwdDeps: () => ({ dataDir: root, sessionIndex, db: db.db }),
          broker,
        })
      ),
      isControlEnabled: () => true,
      resolveDeviceRole: async (id) => (id === 1 ? 'viewer' : 'owner'),
    })
    expect((await rpc.dispatch('pty.list', {}, { deviceId: 1 })).status).toBe(403)
    expect(
      (await rpc.dispatch('pty.create', { cwd: wsDir, cols: 80, rows: 24 }, { deviceId: 1 })).status
    ).toBe(403)
    const created = await rpc.dispatch(
      'pty.create',
      { cwd: wsDir, cols: 80, rows: 24 },
      { deviceId: 2 }
    )
    expect(created.status).toBe(200)
    const ptyId = (created.body as { data: { id: string } }).data.id
    expect((await rpc.dispatch('pty.kill', { ptyId }, { deviceId: 1 })).status).toBe(403)

    const ptyWs = new PtyWsServer({
      isControlEnabled: () => true,
      isDeviceActive: async () => true,
      canDeviceMutate: async (id) => id !== 1,
      authorizeCwd: async (cwd) => (cwd === wsDir ? wsDir : null),
      broker,
    })
    const server = http.createServer()
    server.on('upgrade', (req, sock, head) => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      ptyWs.handleUpgrade(req, sock, head, {
        expectedHosts: new Set([`127.0.0.1:${port}`]),
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const origin = `http://127.0.0.1:${port}`
    const upgradeStatus = (p: string): Promise<number> =>
      new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${p}`, { headers: { origin } })
        ws.once('open', () => {
          ws.close()
          resolve(101)
        })
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
        ws.once('error', () => resolve(0))
      })
    try {
      const badTicket = ptyWs.mintTicket(2, { mode: 'attach', ptyId, cwd: wsDir })
      const otherId = '11111111-1111-4111-8111-111111111111'
      expect(await upgradeStatus(`/api/v1/pty/${otherId}/attach?ticket=${badTicket.ticket}`)).toBe(
        403
      )
      expect(await upgradeStatus(`/api/v1/pty/${ptyId}/attach?ticket=${badTicket.ticket}`)).toBe(
        401
      )
      const viewerTicket = ptyWs.mintTicket(1, { mode: 'attach', ptyId, cwd: wsDir })
      expect(await upgradeStatus(`/api/v1/pty/${ptyId}/attach?ticket=${viewerTicket.ticket}`)).toBe(
        403
      )
      const okTicket = ptyWs.mintTicket(2, { mode: 'attach', ptyId, cwd: wsDir })
      expect(await upgradeStatus(`/api/v1/pty/${ptyId}/attach?ticket=${okTicket.ticket}`)).toBe(101)
      expect((await broker.list()).some((p) => p.id === ptyId && p.alive)).toBe(true)
    } finally {
      ptyWs.closeAll()
      server.close()
      broker.killAll()
    }
  })
})
