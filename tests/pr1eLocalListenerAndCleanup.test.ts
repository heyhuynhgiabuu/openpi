import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startOpenPiDaemon, type RunningOpenPiDaemon } from '../daemon/runtime'
import { createLocalListenerFixture, rawHttp, rawWsUpgrade } from './helpers/localListenerFixture'

const tempDirs: string[] = []
let activeDaemon: RunningOpenPiDaemon | null = null

afterEach(async () => {
  await activeDaemon?.stop()
  activeDaemon = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('PR 1e direct TCP localPort listener & listener-scoped origin checks', () => {
  it('enforces CF Access on primary while serving 127.0.0.1 localPort with strict Host/Origin and non-Secure cookie', async () => {
    const { dataDir, keyFile, wsDir } = createLocalListenerFixture(tempDirs)
    const daemon = await startOpenPiDaemon({
      dataDir,
      host: '127.0.0.1',
      port: 0,
      localPort: 0,
      trustProxy: true,
      allowedOrigins: ['https://coca.example'],
      cfAccess: { team: 'myteam.cloudflareaccess.com', aud: 'test-aud-123' },
      controlEnabled: true,
      controlSocket: false,
      uiMode: 'none',
      workspaces: [wsDir],
      env: { COCA_KEY_FILE: keyFile, HOME: dataDir },
    })
    activeDaemon = daemon
    const localPort = daemon.localPort ?? 0
    expect(localPort).toBeGreaterThan(0)
    const localBase = `http://127.0.0.1:${localPort}`

    const primaryRes = await fetch(`http://127.0.0.1:${daemon.port}/api/health`)
    expect(primaryRes.status).toBe(403)
    expect(await primaryRes.json()).toEqual({ error: 'cf_access_invalid' })

    const { code } = daemon.auth.beginPairing()
    const pairRes = await fetch(`${localBase}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: localBase },
      body: JSON.stringify({ code, name: 'Mac Local' }),
    })
    expect(pairRes.status).toBe(200)
    const { deviceToken } = (await pairRes.json()) as { deviceToken: string }
    const authHdr = { authorization: `Bearer ${deviceToken}` }

    expect((await fetch(`${localBase}/api/health`, { headers: authHdr })).status).toBe(200)
    expect(
      (
        await fetch(`${localBase}/api/rpc/app.info`, {
          method: 'POST',
          headers: { ...authHdr, origin: localBase, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status
    ).toBe(200)
    const cookieRes = await fetch(`${localBase}/api/files/session`, {
      method: 'POST',
      headers: { ...authHdr, origin: localBase },
    })
    expect(cookieRes.status).toBe(200)
    expect(cookieRes.headers.get('set-cookie') ?? '').not.toContain('Secure')

    const badHost = await rawHttp({
      port: localPort,
      path: '/api/health',
      headers: { host: 'evil.example', ...authHdr },
    })
    expect(badHost.status).toBe(403)
    expect(JSON.parse(badHost.body)).toEqual({ error: 'forbidden_host' })

    const primaryOriginOnLocal = await rawHttp({
      port: localPort,
      path: '/api/rpc/app.info',
      method: 'POST',
      headers: { ...authHdr, origin: 'https://coca.example', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(primaryOriginOnLocal.status).toBe(403)
    expect(JSON.parse(primaryOriginOnLocal.body)).toEqual({ error: 'forbidden_origin' })

    const mintRes = await fetch(`${localBase}/api/pty/ticket`, {
      method: 'POST',
      headers: { ...authHdr, origin: localBase, 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: wsDir, cols: 80, rows: 24 }),
    })
    expect(mintRes.status).toBe(200)
    const { ticket } = (await mintRes.json()) as { ticket: string }
    expect(
      await rawWsUpgrade(localPort, `/api/pty/ws?ticket=${ticket}`, {
        host: 'evil.example',
        origin: 'http://evil.example',
      })
    ).toBe(403)
    expect(
      await rawWsUpgrade(localPort, `/api/pty/ws?ticket=${ticket}`, {
        origin: 'https://coca.example',
      })
    ).toBe(403)
  })

  it('does not leak isUnixSocket from a Unix-socket primary to TCP localPort on HTTP or WS upgrades', async () => {
    if (process.platform === 'win32') return
    const { dataDir, keyFile, wsDir, sockDir } = createLocalListenerFixture(tempDirs)
    const daemon = await startOpenPiDaemon({
      dataDir,
      socketPath: path.join(sockDir, 'p.sock'),
      localPort: 0,
      controlEnabled: true,
      controlSocket: false,
      uiMode: 'none',
      workspaces: [wsDir],
      env: { COCA_KEY_FILE: keyFile, HOME: dataDir },
    })
    activeDaemon = daemon
    const localPort = daemon.localPort ?? 0
    const localBase = `http://127.0.0.1:${localPort}`
    const { code } = daemon.auth.beginPairing()
    const pairRes = await fetch(`${localBase}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: localBase },
      body: JSON.stringify({ code, name: 'Mac' }),
    })
    const { deviceToken } = (await pairRes.json()) as { deviceToken: string }

    const badHttp = await rawHttp({
      port: localPort,
      path: '/api/rpc/app.info',
      method: 'POST',
      headers: {
        authorization: `Bearer ${deviceToken}`,
        host: `evil.example:${localPort}`,
        origin: `http://evil.example:${localPort}`,
        'content-type': 'application/json',
      },
      body: '{}',
    })
    expect(badHttp.status).toBe(403)
    expect(JSON.parse(badHttp.body)).toEqual({ error: 'forbidden_origin' })
    expect(
      await rawWsUpgrade(localPort, '/api/pty/ws?ticket=invalid', {
        host: `evil.example:${localPort}`,
        origin: `http://evil.example:${localPort}`,
      })
    ).toBe(403)
  })
})
