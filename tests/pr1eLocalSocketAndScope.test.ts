import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { runServicePreflight } from '../daemon/cli/servicePreflight'
import { daemonConfigSchema } from '../daemon/daemonConfigSchema'
import { validateLocalListeners } from '../daemon/localListeners'
import { startOpenPiDaemon, type RunningOpenPiDaemon } from '../daemon/runtime'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { GateRegistry } from '../server/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { SseHub } from '../server/remote/sse'
import { createLocalListenerFixture, rawHttp } from './helpers/localListenerFixture'

const extraDirs: string[] = []
let activeDaemon: RunningOpenPiDaemon | null = null
let activeServer: RunningRemoteServer | null = null

afterEach(async () => {
  await activeServer?.stop()
  activeServer = null
  await activeDaemon?.stop()
  activeDaemon = null
  while (extraDirs.length > 0) {
    const dir = extraDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('PR 1e localSocketPath validation, rollback, and scope=conv SSE', () => {
  it('binds localSocketPath 0600 in 0700 dir, rejects unsafe/colliding/win32 specs, and rolls back primary on bind failure', async () => {
    const { dataDir, keyFile, sockDir } = createLocalListenerFixture(extraDirs)
    const badParent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'c1e-755-')))
    const symParent = path.join(os.tmpdir(), `c1e-sym-${randomBytes(4).toString('hex')}`)
    extraDirs.push(badParent, symParent)
    fs.chmodSync(badParent, 0o755)
    fs.symlinkSync(sockDir, symParent)

    expect(daemonConfigSchema.safeParse({ localPort: 8787 }).success).toBe(false)
    expect(daemonConfigSchema.safeParse({ port: 9000, localPort: 9000 }).success).toBe(false)
    expect(daemonConfigSchema.safeParse({ localSocketPath: 'relative.sock' }).success).toBe(false)
    expect(
      daemonConfigSchema.safeParse({
        socketPath: path.join(sockDir, 'a.sock'),
        localSocketPath: path.join(sockDir, 'a.sock'),
      }).success
    ).toBe(false)
    expect(() =>
      validateLocalListeners({
        localSocketPath: path.join(sockDir, 'w.sock'),
        primaryBind: { kind: 'tcp', host: '127.0.0.1', port: 8787, allowNonLoopback: false },
        platform: 'win32',
      })
    ).toThrow(/POSIX/)
    await expect(
      startOpenPiDaemon({
        dataDir,
        port: 0,
        localSocketPath: path.join(sockDir, 'win.sock'),
        platform: 'win32',
        controlSocket: false,
        uiMode: 'none',
        env: { COCA_KEY_FILE: keyFile, HOME: dataDir },
      })
    ).rejects.toThrow(/POSIX/)

    if (process.platform !== 'win32') {
      const localSock = path.join(sockDir, 'l.sock')
      expect(() =>
        validateLocalListeners({
          localSocketPath: path.join(badParent, 'x.sock'),
          primaryBind: { kind: 'tcp', host: '127.0.0.1', port: 8787, allowNonLoopback: false },
        })
      ).toThrow(/unsafe permissions/)
      expect(() =>
        validateLocalListeners({
          localSocketPath: path.join(symParent, 'x.sock'),
          primaryBind: { kind: 'tcp', host: '127.0.0.1', port: 8787, allowNonLoopback: false },
        })
      ).toThrow(/symlinks rejected/)
      const danglingParent = path.join(
        os.tmpdir(),
        `c1e-dangling-${randomBytes(4).toString('hex')}`
      )
      fs.symlinkSync(
        path.join(os.tmpdir(), `c1e-missing-${randomBytes(4).toString('hex')}`),
        danglingParent
      )
      extraDirs.push(danglingParent)
      expect(() =>
        validateLocalListeners({
          localSocketPath: path.join(danglingParent, 'x.sock'),
          primaryBind: { kind: 'tcp', host: '127.0.0.1', port: 8787, allowNonLoopback: false },
          requireParentDirExists: false,
        })
      ).toThrow(/symlinks rejected/)
      expect(
        validateLocalListeners({
          localSocketPath: path.join(
            os.tmpdir(),
            `c1e-absent-${randomBytes(4).toString('hex')}`,
            'x.sock'
          ),
          primaryBind: { kind: 'tcp', host: '127.0.0.1', port: 8787, allowNonLoopback: false },
          requireParentDirExists: false,
        }).localSocketPath
      ).toContain('x.sock')
      expect(() =>
        validateLocalListeners({
          localSocketPath: path.join(sockDir, 'ctrl.sock'),
          controlSocketPath: path.join(sockDir, 'ctrl.sock'),
          primaryBind: { kind: 'tcp', host: '127.0.0.1', port: 8787, allowNonLoopback: false },
        })
      ).toThrow(/collide/)

      const daemon = await startOpenPiDaemon({
        dataDir,
        port: 0,
        localSocketPath: localSock,
        cfAccess: { team: 'myteam.cloudflareaccess.com', aud: 'test-aud-123' },
        controlSocket: false,
        uiMode: 'none',
        env: { COCA_KEY_FILE: keyFile, HOME: dataDir },
      })
      activeDaemon = daemon
      expect(fs.statSync(localSock).mode & 0o777).toBe(0o600)
      const { code } = daemon.auth.beginPairing()
      const pair = await rawHttp({
        socketPath: localSock,
        path: '/api/pair',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, name: 'Sock' }),
      })
      expect(pair.status).toBe(200)
      const token = (JSON.parse(pair.body) as { deviceToken: string }).deviceToken
      const health = await rawHttp({
        socketPath: localSock,
        path: '/api/health',
        headers: { authorization: `Bearer ${token}` },
      })
      expect(health.status).toBe(200)
      await daemon.stop()
      activeDaemon = null
      expect(fs.existsSync(localSock)).toBe(false)

      const blocker = path.join(sockDir, 'blocker')
      fs.writeFileSync(blocker, 'keep')
      await expect(
        startOpenPiDaemon({
          dataDir,
          port: 0,
          localSocketPath: blocker,
          controlSocket: false,
          uiMode: 'none',
          env: { COCA_KEY_FILE: keyFile, HOME: dataDir },
        })
      ).rejects.toThrow(/non-socket/)
      expect(fs.existsSync(path.join(dataDir, 'daemon.lock'))).toBe(false)
    }

    fs.writeFileSync(
      path.join(dataDir, 'daemon.json'),
      JSON.stringify({ port: 8788, localPort: 8788 }),
      { mode: 0o600 }
    )
    expect(
      runServicePreflight({ repoRoot: dataDir, dataDir, env: {}, platform: process.platform }).ok
    ).toBe(false)
  })

  it('validates scope=conv params, ignores cursor/Last-Event-ID, and excludes scope=conv from hasGlobalDeviceClient', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    const auth = new RemoteAuth(await RemoteDeviceStore.open(db))
    const hub = new SseHub(new GateRegistry(), Date.now, undefined, undefined, async () => {
      return async () => undefined
    })
    hub.start()
    activeServer = await startRemoteServer({
      auth,
      handlers: {},
      hub,
      authorizeConversationEvents: (id) => id === 7,
      port: 0,
      host: '127.0.0.1',
    })
    const base = `http://127.0.0.1:${activeServer.port}`
    const { code } = auth.beginPairing()
    const paired = await auth.pair(code, 'Dev', '127.0.0.1')
    if (!paired.ok) throw new Error('pair failed')
    const authHdr = { authorization: `Bearer ${paired.deviceToken}` }
    try {
      for (const qs of [
        'scope=bogus',
        'scope=conv&scope=all&conv=7',
        'scope=conv',
        'scope=conv&conv=abc',
        'scope=conv&conv=7&conv=8',
        'cursor=a:1&cursor=a:2',
        'scope=conv&conv=7&cursor=a:1&cursor=a:2',
      ]) {
        expect((await fetch(`${base}/api/v1/events?${qs}`, { headers: authHdr })).status).toBe(400)
      }
      expect(
        (await fetch(`${base}/api/v1/events?scope=conv&conv=999`, { headers: authHdr })).status
      ).toBe(404)

      const ac = new AbortController()
      const res = await fetch(`${base}/api/v1/events?scope=conv&conv=7&cursor=0123456789abcdef:9`, {
        headers: { ...authHdr, 'last-event-id': '0123456789abcdef:9' },
        signal: ac.signal,
      })
      expect(res.status).toBe(200)
      const reader = res.body?.getReader()
      const first = await reader?.read()
      const text = new TextDecoder().decode(first?.value)
      expect(text).not.toContain('event: resync')
      expect(hub.hasGlobalDeviceClient(paired.device.id)).toBe(false)
      ac.abort()
    } finally {
      hub.stop()
      await activeServer.stop()
      activeServer = null
      await db.close()
    }
  })
})
