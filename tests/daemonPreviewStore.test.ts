import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileSessionStore } from '../daemon/fileSession'
import { createDaemonPreviewStore, PREVIEW_ROUTE_PREFIX } from '../daemon/previewStore'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer, type RunningRemoteServer } from '../server/remote/server'
import { PREVIEW_CSP, PREVIEW_PERMISSIONS_POLICY } from '../server/services/previewPolicy'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { HTML_PREVIEW_MAX_BYTES } from '../src/lib/ipc'

let activeServer: RunningRemoteServer | null = null
let activeDb: UnifiedDatabase | null = null
const tempDirs: string[] = []

afterEach(async () => {
  await activeServer?.stop()
  activeServer = null
  await activeDb?.close()
  activeDb = null
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

async function setupServer(nowFn: () => number, maxPerMinute?: number) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coca-preview-')))
  tempDirs.push(root)
  activeDb = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
  const devices = await RemoteDeviceStore.open(activeDb.db)
  const auth = new RemoteAuth(devices)
  const fileSessions = new FileSessionStore()
  const previewStore = createDaemonPreviewStore({ now: nowFn, maxPerMinute })
  auth.onRevoke((deviceId) => {
    fileSessions.dropDevice(deviceId)
    previewStore.dropDevice(deviceId)
  })
  const rpc = createRpcDispatcher({
    methods: new Map(previewStore.methods),
    isControlEnabled: () => false,
    resolveDeviceRole: async () => 'owner',
  })
  activeServer = await startRemoteServer({
    auth,
    handlers: {},
    port: 0,
    host: '127.0.0.1',
    rpc,
    fileRoutes: {
      fileSessions,
      isDeviceActive: (id) => auth.isDeviceActive(id),
      serveFile: async (_req, res) => {
        res.writeHead(404)
        res.end()
      },
      servePreview: (token, deviceId, res) => previewStore.servePreview(token, deviceId, res),
    },
  })
  const base = `http://127.0.0.1:${activeServer.port}`
  const pair = async (name: string) => {
    const { code } = auth.beginPairing()
    const res = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ code, name }),
    })
    const { deviceToken } = (await res.json()) as { deviceToken: string }
    const sessRes = await fetch(`${base}/api/files/session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${deviceToken}`, origin: base },
    })
    const cookie = (sessRes.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    const row = (await devices.list()).find((d) => d.name === name)
    if (!row) throw new Error(`missing device ${name}`)
    return { token: deviceToken, cookie, id: row.id }
  }
  return { base, auth, previewStore, devA: await pair('A'), devB: await pair('B') }
}

describe('daemon sandboxed HTML preview store and HTTP route', () => {
  it('enforces read-only access, 4 MiB JSON body vs 2 MiB UTF-8 cap, strict headers, cookie/Fetch-Site/owner guards, caps, TTL, and dropDevice', async () => {
    let clock = 1_000_000
    const { base, auth, previewStore, devA, devB } = await setupServer(() => clock)

    const setPreview = async (token: string, html: string, previousToken?: string) => {
      const res = await fetch(`${base}/api/rpc/preview.set`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          origin: base,
          'content-type': 'application/json',
        },
        body: JSON.stringify(previousToken ? { html, previousToken } : { html }),
      })
      return {
        status: res.status,
        json: (await res.json()) as {
          ok?: boolean
          data?: { token: string; url: string }
          error?: string
        },
      }
    }

    // Works with controlEnabled: false and accepts JSON-escaped payload > 2 MiB on the wire.
    const escapedHtml = '<script>window.x=1</script>' + '"'.repeat(1_200_000)
    expect(Buffer.byteLength(escapedHtml, 'utf8')).toBeLessThan(HTML_PREVIEW_MAX_BYTES)
    expect(Buffer.byteLength(JSON.stringify({ html: escapedHtml }), 'utf8')).toBeGreaterThan(
      HTML_PREVIEW_MAX_BYTES
    )
    const bigOk = await setPreview(devA.token, escapedHtml)
    expect(bigOk.status).toBe(200)
    const bigToken = bigOk.json.data?.token
    const bigUrl = bigOk.json.data?.url
    expect(bigUrl).toBe(`${PREVIEW_ROUTE_PREFIX}${bigToken}`)

    // Multi-byte UTF-8 exceeding 2 MiB raw bytes is rejected even if UTF-16 length <= 2 MiB.
    const tooManyBytes = 'é'.repeat(HTML_PREVIEW_MAX_BYTES / 2 + 10)
    const tooBig = await setPreview(devA.token, tooManyBytes)
    expect(tooBig.status).toBe(413)

    // Exact security headers on GET /api/files/preview/:token.
    const getOk = await fetch(`${base}${bigUrl}`, { headers: { cookie: devA.cookie } })
    expect(getOk.status).toBe(200)
    expect(getOk.headers.get('content-security-policy')).toBe(
      `sandbox allow-scripts; ${PREVIEW_CSP}`
    )
    expect(getOk.headers.get('permissions-policy')).toBe(PREVIEW_PERMISSIONS_POLICY)
    expect(getOk.headers.get('cross-origin-resource-policy')).toBe('same-origin')
    expect(getOk.headers.get('x-content-type-options')).toBe('nosniff')
    expect(getOk.headers.get('referrer-policy')).toBe('no-referrer')
    expect(getOk.headers.get('cache-control')).toBe('private, no-store')
    expect(await getOk.text()).toBe(escapedHtml)

    // Auth, Fetch-Site, bad UUID, cross-device, TTL, and revocation guards.
    expect((await fetch(`${base}${bigUrl}`)).status).toBe(401)
    expect(
      (
        await fetch(`${base}${bigUrl}`, {
          headers: { cookie: devA.cookie, 'sec-fetch-site': 'cross-site' },
        })
      ).status
    ).toBe(403)
    expect(
      (
        await fetch(`${base}${PREVIEW_ROUTE_PREFIX}not-a-uuid`, {
          headers: { cookie: devA.cookie },
        })
      ).status
    ).toBe(404)
    expect((await fetch(`${base}${bigUrl}`, { headers: { cookie: devB.cookie } })).status).toBe(404)

    // Per-device cap (8) evicts only devA's oldest without touching devB's slot.
    const devBSlot = await setPreview(devB.token, '<p>B</p>')
    const devBUrl = devBSlot.json.data?.url ?? ''
    for (let i = 0; i < 8; i += 1) {
      expect((await setPreview(devA.token, `<p>${i}</p>`)).status).toBe(200)
    }
    expect((await fetch(`${base}${bigUrl}`, { headers: { cookie: devA.cookie } })).status).toBe(404)
    expect((await fetch(`${base}${devBUrl}`, { headers: { cookie: devB.cookie } })).status).toBe(
      200
    )

    // TTL expiration returns 404.
    clock += 16 * 60_000
    expect((await fetch(`${base}${devBUrl}`, { headers: { cookie: devB.cookie } })).status).toBe(
      404
    )

    // previousToken replaces prior slot; preview.dispose removes slot.
    const r1 = await setPreview(devA.token, '<p>r1</p>')
    const r2 = await setPreview(devA.token, '<p>r2</p>', r1.json.data?.token)
    expect(
      (await fetch(`${base}${r1.json.data?.url}`, { headers: { cookie: devA.cookie } })).status
    ).toBe(404)
    expect(
      (await fetch(`${base}${r2.json.data?.url}`, { headers: { cookie: devA.cookie } })).status
    ).toBe(200)
    const dispRes = await fetch(`${base}/api/rpc/preview.dispose`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${devA.token}`,
        origin: base,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ token: r2.json.data?.token }),
    })
    expect(dispRes.status).toBe(200)
    expect(
      (await fetch(`${base}${r2.json.data?.url}`, { headers: { cookie: devA.cookie } })).status
    ).toBe(404)

    // dropDevice removes slot independently while devA cookie stays valid -> 404.
    const dropTarget = await setPreview(devA.token, '<p>drop</p>')
    previewStore.dropDevice(devA.id)
    expect(
      (await fetch(`${base}${dropTarget.json.data?.url}`, { headers: { cookie: devA.cookie } }))
        .status
    ).toBe(404)

    // clear() empties remaining slots.
    const clr = await setPreview(devA.token, '<p>clr</p>')
    previewStore.clear()
    expect(
      (await fetch(`${base}${clr.json.data?.url}`, { headers: { cookie: devA.cookie } })).status
    ).toBe(404)

    // Device revocation invalidates preview slot and cookie immediately.
    const freshB = await setPreview(devB.token, '<p>B2</p>')
    const freshBUrl = freshB.json.data?.url ?? ''
    expect((await fetch(`${base}${freshBUrl}`, { headers: { cookie: devB.cookie } })).status).toBe(
      200
    )
    await auth.revokeDevice(devB.id)
    expect((await fetch(`${base}${freshBUrl}`, { headers: { cookie: devB.cookie } })).status).toBe(
      401
    )
  })

  it('rate-limits preview.set per device before reading request bodies', async () => {
    let clock = 2_000_000
    const { base, devA, devB } = await setupServer(() => clock, 2)
    const send = (token: string, rawBody: string) =>
      fetch(`${base}/api/rpc/preview.set`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          origin: base,
          'content-type': 'application/json',
        },
        body: rawBody,
      })

    expect((await send(devA.token, JSON.stringify({ html: '<p>1</p>' }))).status).toBe(200)
    expect((await send(devA.token, JSON.stringify({ html: '<p>2</p>' }))).status).toBe(200)
    // Malformed JSON would return 400 if readJsonBody ran; 429 proves rejection happens pre-body.
    const limited = await send(devA.token, '{')
    expect(limited.status).toBe(429)
    expect(((await limited.json()) as { error?: string }).error).toBe('rate_limited')
    expect((await send(devB.token, JSON.stringify({ html: '<p>B</p>' }))).status).toBe(200)

    clock += 60_001
    expect((await send(devA.token, JSON.stringify({ html: '<p>3</p>' }))).status).toBe(200)
  })
})
