// @vitest-environment jsdom
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serveAuthorizedArtifactRequest } from '../daemon/artifactServe'
import { FileSessionStore } from '../daemon/fileSession'
import { buildArtifactRpcMethods } from '../daemon/rpc/artifactMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { ArtifactPreview } from '../src/components/ArtifactPreview'
import { ArtifactToolRow } from '../src/components/conversation/ArtifactToolRow'
import { ARTIFACT_MAX_PER_CONVERSATION } from '../src/lib/ipc/sandboxedArtifacts'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer } from '../server/remote/server'
import { createArtifactStore } from '../server/services/artifactStore'
import { openUnifiedDatabase } from '../server/services/unifiedDb'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.unstubAllGlobals()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('coca.artifact HTTP, RPC, store invariants, and UI bridge', () => {
  it('enforces file-cookie/Sec-Fetch-Site/query-param auth over startRemoteServer, plus quotas, update versioning, and rate limit', async () => {
    const dir = makeTempDir('coca-art-http-')
    const db = await openUnifiedDatabase(path.join(dir, 'coca.sqlite'))
    const devices = await RemoteDeviceStore.open(db.db)
    const auth = new RemoteAuth(devices)
    const fileSessions = new FileSessionStore()
    const pair = auth.beginPairing()
    const paired = await auth.pair(pair.code, 'web-test', '127.0.0.1')
    if (!paired.ok) throw new Error('pair failed')
    const store = createArtifactStore(db.db)
    const created = await store.publish({
      conversationId: 1,
      title: 'Counter',
      html: '<!doctype html><html><body>OK_HTTP_BODY</body></html>',
      initialState: { n: 1 },
    })
    const bumped = await store.publish({
      conversationId: 1,
      artifactId: created.id,
      title: 'Counter v2',
      html: '<!doctype html><html><body>OK_HTTP_BODY_V2</body></html>',
    })
    expect(bumped.version).toBe(2)
    expect((await store.get(created.id))?.state).toEqual({ n: 1 })
    await expect(
      store.publish({
        conversationId: 2,
        artifactId: created.id,
        title: 'Cross conv',
        html: '<p>no</p>',
      })
    ).rejects.toThrow(/not found/)

    let clockMs = 1000
    const rpc = createRpcDispatcher({
      methods: new Map(
        buildArtifactRpcMethods({
          artifactStore: store,
          isAuthorizedConversation: (id) => id === 1,
          now: () => clockMs,
        })
      ),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })
    // Missing `state` key MUST fail with 400 (never wipe to {}).
    const missingState = await rpc.dispatch(
      'artifact.setState',
      { id: created.id },
      { deviceId: paired.device.id }
    )
    expect(missingState.status).toBe(400)
    expect((await store.get(created.id))?.state).toEqual({ n: 1 })
    // List, get, and delete RPCs.
    expect(
      (await rpc.dispatch('artifact.list', { conversationId: 1 }, { deviceId: paired.device.id }))
        .status
    ).toBe(200)
    expect(
      (await rpc.dispatch('artifact.get', { id: created.id }, { deviceId: paired.device.id }))
        .status
    ).toBe(200)
    // Rate limit (>120/min) returns 429.
    let saw429 = false
    for (let i = 0; i < 121; i += 1) {
      const r = await rpc.dispatch(
        'artifact.setState',
        { id: created.id, state: { n: i } },
        { deviceId: 99 }
      )
      if (r.status === 429) saw429 = true
    }
    expect(saw429).toBe(true)
    clockMs += 61_000
    expect(
      (
        await rpc.dispatch(
          'artifact.setState',
          { id: created.id, state: { n: 7 } },
          { deviceId: 99 }
        )
      ).status
    ).toBe(200)

    // Real HTTP route test via startRemoteServer -> allowlist -> serverFiles -> artifactServe.
    const server = await startRemoteServer({
      auth,
      handlers: {},
      port: 0,
      rpc,
      fileRoutes: {
        fileSessions,
        isDeviceActive: async () => true,
        serveFile: async (_req, res) => {
          res.writeHead(404)
          res.end()
        },
        serveArtifact: (id, res) =>
          serveAuthorizedArtifactRequest(
            { artifactStore: store, isAuthorizedConversation: (cid) => cid === 1 },
            id,
            res
          ),
      },
    })
    try {
      const url = `http://127.0.0.1:${server.port}/api/files/artifact/${created.id}?v=2&r=1`
      expect((await fetch(url)).status).toBe(401)

      const mint = fileSessions.mint(paired.device.id)
      const cookie = `coca_file_session=${mint.token}`
      expect(
        (await fetch(url, { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status
      ).toBe(403)
      const ok = await fetch(url, { headers: { cookie, 'sec-fetch-site': 'same-origin' } })
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-security-policy')).toContain('sandbox allow-scripts;')
      expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await ok.text()).toContain('OK_HTTP_BODY_V2')

      // Delete RPC removes row and subsequent HTTP GET returns 404.
      const del = await rpc.dispatch(
        'artifact.delete',
        { id: created.id },
        { deviceId: paired.device.id }
      )
      expect(del.status).toBe(200)
      expect((await fetch(url, { headers: { cookie } })).status).toBe(404)

      // Quota cap (32 per conversation).
      for (let i = 0; i < ARTIFACT_MAX_PER_CONVERSATION; i += 1) {
        await store.publish({ conversationId: 1, title: `A${i}`, html: '<p>x</p>' })
      }
      await expect(
        store.publish({ conversationId: 1, title: 'Overflow', html: '<p>x</p>' })
      ).rejects.toThrow(/max 32/)
    } finally {
      await server.stop()
      await db.close()
    }
  })

  it('mints nonce before loading iframe, flushes pending state on reload, and hides Open button on error rows', async () => {
    const saves: Array<{ id: string; state: unknown }> = []
    let version = 1
    vi.stubGlobal('openpi', {
      getSandboxedArtifact: vi.fn(async (id: string) => ({
        id,
        conversationId: 1,
        title: 'Pad',
        version,
        url: `/api/files/artifact/${id}`,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        state: { count: version },
      })),
      setSandboxedArtifactState: vi.fn(async (id: string, state: unknown) => {
        saves.push({ id, state })
        return {
          id,
          conversationId: 1,
          title: 'Pad',
          version,
          url: `/api/files/artifact/${id}`,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
          state,
        }
      }),
    })

    const { findByTitle, getByLabelText } = render(() => (
      <ArtifactPreview artifactId="art12345678" />
    ))
    const frame = (await findByTitle('Artifact: Pad')) as HTMLIFrameElement
    const posted: unknown[] = []
    const fakeWin = { postMessage: (msg: unknown) => posted.push(msg) } as unknown as Window
    Object.defineProperty(frame, 'contentWindow', { value: fakeWin, configurable: true })

    fireEvent.load(frame)
    expect(posted).toHaveLength(1)
    const init = posted[0] as { type: string; nonce: string }
    expect(init.type).toBe('coca:artifact:init')

    // Send a setState, then reload immediately before 250ms debounce elapses -> must flush.
    window.dispatchEvent(
      new MessageEvent('message', {
        source: fakeWin,
        origin: 'null',
        data: { type: 'coca:artifact:setState', nonce: init.nonce, state: { count: 99 } },
      })
    )
    version = 2
    fireEvent.click(getByLabelText('Reload artifact'))
    await waitFor(() => expect(saves).toEqual([{ id: 'art12345678', state: { count: 99 } }]))

    // Error ArtifactToolRow MUST NOT render an "Open artifact" button.
    const errRender = render(() => (
      <ArtifactToolRow
        card={{
          toolCallId: 't1',
          toolName: 'artifact_publish',
          streaming: false,
          isError: true,
          args: {},
          output: 'Failed "Pad" (id: art12345678, v1)',
        }}
        shimmerActive={false}
      />
    ))
    expect(errRender.queryByText('Open artifact')).toBeNull()
  })
})
