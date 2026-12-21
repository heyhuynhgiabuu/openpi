import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { serveAuthorizedFileRequest } from '../daemon/fileServe'
import { FileSessionStore } from '../daemon/fileSession'
import { RemoteAuth } from '../electron/remote/auth'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function setupServer() {
  const wsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-fileserve-ws-')))
  const outsideDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-fileserve-out-'))
  )
  fs.mkdirSync(path.join(wsDir, '.git'), { recursive: true })
  fs.writeFileSync(path.join(wsDir, '.git', 'config'), '[core]\n')
  fs.writeFileSync(path.join(wsDir, '.env'), 'SECRET=1\n')
  fs.writeFileSync(path.join(wsDir, 'pic.png'), Buffer.from('PNGDATA1234567890'))
  fs.writeFileSync(path.join(wsDir, 'empty.png'), Buffer.alloc(0))
  fs.writeFileSync(path.join(wsDir, 'page.html'), '<script>alert(1)</script>')
  fs.writeFileSync(path.join(wsDir, 'icon.svg'), '<svg onload="alert(1)"></svg>')
  fs.writeFileSync(path.join(wsDir, 'app.js'), 'console.log(1)')
  fs.writeFileSync(path.join(outsideDir, 'secret.png'), 'nope')
  fs.symlinkSync(path.join(outsideDir, 'secret.png'), path.join(wsDir, 'link.png'))

  const rows: Array<{
    id: number
    name: string
    tokenHash: string
    createdAt: string
    lastSeenAt: string
    revokedAt: string | null
  }> = []
  const store = {
    create: async (name: string, tokenHash: string, now: Date) => {
      const id = rows.length + 1
      rows.push({
        id,
        name,
        tokenHash,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        revokedAt: null,
      })
      return id
    },
    list: async () => rows,
    touch: async () => undefined,
    findActiveByHash: async (hash: string) =>
      rows.find((r) => r.tokenHash === hash && r.revokedAt === null) ?? null,
    isActive: async (id: number) => rows.some((r) => r.id === id && r.revokedAt === null),
    revoke: async (id: number) => {
      const row = rows.find((r) => r.id === id)
      if (!row || row.revokedAt !== null) return false
      row.revokedAt = new Date().toISOString()
      return true
    },
  }
  // SAFETY: fake store satisfies every method invoked by RemoteAuth in this test.
  const auth = new RemoteAuth(store as unknown as ConstructorParameters<typeof RemoteAuth>[0])
  const fileSessions = new FileSessionStore()
  const server: RunningRemoteServer = await startRemoteServer({
    auth,
    handlers: {
      health: async () => ({ status: 200, body: { ok: true } }),
    },
    fileRoutes: {
      fileSessions,
      isDeviceActive: (id) => auth.isDeviceActive(id),
      serveFile: (req, res) =>
        serveAuthorizedFileRequest(
          {
            resolveAuthorizedCwd: async (raw) => (path.resolve(raw) === wsDir ? wsDir : null),
          },
          req,
          res
        ),
    },
    port: 0,
    host: '127.0.0.1',
  })

  cleanups.push(async () => {
    fileSessions.clear()
    await server.stop()
    fs.rmSync(wsDir, { recursive: true, force: true })
    fs.rmSync(outsideDir, { recursive: true, force: true })
  })

  const baseUrl = `http://127.0.0.1:${server.port}`
  const pair = auth.beginPairing()
  const paired = await auth.pair(pair.code, 'Files Test', '127.0.0.1')
  if (!paired.ok) throw new Error('Expected pairing to succeed')
  return {
    baseUrl,
    wsDir,
    outsideDir,
    token: paired.deviceToken,
    deviceId: paired.device.id,
    auth,
  }
}

async function mintCookie(baseUrl: string, token: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/files/session`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, origin: baseUrl },
  })
  expect(res.status).toBe(200)
  const setCookie = res.headers.get('set-cookie') ?? ''
  expect(setCookie).toContain('HttpOnly')
  expect(setCookie).toContain('SameSite=Strict')
  expect(setCookie).toContain('Path=/api/files/')
  expect(setCookie).not.toContain(token)
  return setCookie.split(';')[0] ?? ''
}

describe('daemon /api/files/ security matrix', () => {
  it('enforces cookie isolation, protected paths, symlinks, XSS headers, ranges, HEAD, and revocation', async () => {
    const { baseUrl, wsDir, outsideDir, token, deviceId, auth } = await setupServer()
    const cookie = await mintCookie(baseUrl, token)
    const fileUrl = (filePath: string, cwd = wsDir) =>
      `${baseUrl}/api/files/?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(filePath)}`

    // File cookie must NOT authenticate bearer endpoints.
    expect((await fetch(`${baseUrl}/api/health`, { headers: { cookie } })).status).toBe(401)
    expect((await fetch(`${baseUrl}/api/events`, { headers: { cookie } })).status).toBe(401)
    expect(
      (
        await fetch(`${baseUrl}/api/rpc/app.info`, {
          method: 'POST',
          headers: { cookie, origin: baseUrl, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status
    ).toBe(401)

    // Missing cookie -> 401; duplicate params -> 400; unauthorized workspace -> 403.
    expect((await fetch(fileUrl('pic.png'))).status).toBe(401)
    expect(
      (
        await fetch(
          `${baseUrl}/api/files/?cwd=${encodeURIComponent(wsDir)}&cwd=${encodeURIComponent(wsDir)}&path=pic.png`,
          { headers: { cookie } }
        )
      ).status
    ).toBe(400)
    expect((await fetch(fileUrl('secret.png', outsideDir), { headers: { cookie } })).status).toBe(
      403
    )

    // Protected files, traversal, and symlinks -> 403.
    fs.mkdirSync(path.join(wsDir, '.pi'), { recursive: true })
    fs.writeFileSync(path.join(wsDir, '.pi', 'mcp.json'), '{"mcpServers":{}}')
    expect((await fetch(fileUrl('.env'), { headers: { cookie } })).status).toBe(403)
    expect((await fetch(fileUrl('.pi/mcp.json'), { headers: { cookie } })).status).toBe(403)
    expect((await fetch(fileUrl('.git/config'), { headers: { cookie } })).status).toBe(403)
    expect((await fetch(fileUrl('../outside/secret.png'), { headers: { cookie } })).status).toBe(
      403
    )
    expect((await fetch(fileUrl('link.png'), { headers: { cookie } })).status).toBe(403)

    // Safe inline PNG + HEAD.
    const pngRes = await fetch(fileUrl('pic.png'), { headers: { cookie } })
    expect(pngRes.status).toBe(200)
    expect(pngRes.headers.get('content-type')).toBe('image/png')
    expect(pngRes.headers.get('content-disposition')).toBeNull()
    expect(pngRes.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(pngRes.headers.get('cross-origin-resource-policy')).toBe('same-origin')
    expect(pngRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await pngRes.text()).toBe('PNGDATA1234567890')

    // Cross-site / cross-port Sec-Fetch-Site rejected on /api/files/.
    expect(
      (
        await fetch(fileUrl('pic.png'), {
          headers: { cookie, 'sec-fetch-site': 'same-site' },
        })
      ).status
    ).toBe(403)
    expect(
      (
        await fetch(fileUrl('pic.png'), {
          headers: { cookie, 'sec-fetch-site': 'same-origin' },
        })
      ).status
    ).toBe(200)

    const headRes = await fetch(fileUrl('pic.png'), { method: 'HEAD', headers: { cookie } })
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('content-length')).toBe('17')
    expect(await headRes.text()).toBe('')

    // Active content forced to attachment + octet-stream; non-ASCII filenames use RFC 5987 filename*.
    fs.writeFileSync(path.join(wsDir, '报告.txt'), 'ok-unicode')
    const uniRes = await fetch(fileUrl('报告.txt'), { headers: { cookie } })
    expect(uniRes.status).toBe(200)
    expect(uniRes.headers.get('content-disposition')).toContain("filename*=UTF-8''")
    expect(uniRes.headers.get('content-disposition')).toContain(encodeURIComponent('报告.txt'))
    expect(await uniRes.text()).toBe('ok-unicode')
    for (const file of ['page.html', 'icon.svg', 'app.js']) {
      const res = await fetch(fileUrl(file), { headers: { cookie } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/octet-stream')
      expect(res.headers.get('content-disposition')).toContain('attachment;')
      expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    }

    // Single range, suffix range, multi-range, empty range, size=0.
    const r206 = await fetch(fileUrl('pic.png'), {
      headers: { cookie, range: 'bytes=0-2' },
    })
    expect(r206.status).toBe(206)
    expect(r206.headers.get('content-range')).toBe('bytes 0-2/17')
    expect(await r206.text()).toBe('PNG')

    const rSuffix = await fetch(fileUrl('pic.png'), {
      headers: { cookie, range: 'bytes=-4' },
    })
    expect(rSuffix.status).toBe(206)
    expect(await rSuffix.text()).toBe('7890')

    expect(
      (await fetch(fileUrl('pic.png'), { headers: { cookie, range: 'bytes=0-1, 3-4' } })).status
    ).toBe(416)
    expect(
      (await fetch(fileUrl('pic.png'), { headers: { cookie, range: 'bytes=-' } })).status
    ).toBe(416)
    expect((await fetch(fileUrl('empty.png'), { headers: { cookie } })).status).toBe(200)
    expect(
      (await fetch(fileUrl('empty.png'), { headers: { cookie, range: 'bytes=0-0' } })).status
    ).toBe(416)

    // Logout clears cookie session.
    const logoutRes = await fetch(`${baseUrl}/api/files/logout`, {
      method: 'POST',
      headers: { cookie, origin: baseUrl },
    })
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0')
    expect((await fetch(fileUrl('pic.png'), { headers: { cookie } })).status).toBe(401)

    // Device revocation invalidates newly minted cookie immediately.
    const cookie2 = await mintCookie(baseUrl, token)
    expect((await fetch(fileUrl('pic.png'), { headers: { cookie: cookie2 } })).status).toBe(200)
    await auth.revokeDevice(deviceId)
    expect((await fetch(fileUrl('pic.png'), { headers: { cookie: cookie2 } })).status).toBe(401)
  })
})
