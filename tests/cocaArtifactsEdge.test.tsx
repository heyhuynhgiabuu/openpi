// @vitest-environment jsdom
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineExtension, createRegistry, type Conversation } from '@earendil-works/pi-durable'
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serveAuthorizedArtifactRequest } from '../daemon/artifactServe'
import { FileSessionStore } from '../daemon/fileSession'
import { buildArtifactRpcMethods } from '../daemon/rpc/artifactMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { COCA_ARTIFACT_EXTENSION } from '../server/pi/durable/artifacts'
import { createMcpIsolationReconciler } from '../server/pi/durable/multiHarnessMcp'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer } from '../server/remote/server'
import { createArtifactStore } from '../server/services/artifactStore'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import { ArtifactPreview } from '../src/components/ArtifactPreview'
import { validateArtifactStateJson } from '../src/lib/ipc/sandboxedArtifacts'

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

describe('coca.artifact R2 regression checks', () => {
  it('keeps coca.artifact excluded on child conversations after mcpIso.reconcile()', async () => {
    const registry = createRegistry()
    registry.install(defineExtension({ name: COCA_ARTIFACT_EXTENSION }))
    const removedNames: string[][] = []
    const fakeConv = {
      id: 2 as Conversation['id'],
      configure: async (change: { extensions?: { remove?: Array<{ name: string }> } | null }) => {
        removedNames.push((change.extensions?.remove ?? []).map((e) => e.name))
      },
    } as unknown as Conversation

    const iso = createMcpIsolationReconciler({
      registry,
      foreignMcpExtensionsFor: () => [],
      childWorkspaces: new Map([[2, '/ws']]),
      getConversation: async (id) => (id === 2 ? fakeConv : undefined),
      ctx: BACKGROUND_CONTEXT,
    })
    await iso.reconcile([])
    expect(removedNames).toEqual([[COCA_ARTIFACT_EXTENSION]])
    expect(iso.foreignExtensions('/ws', true).map((e) => e.name)).toContain(COCA_ARTIFACT_EXTENSION)
    expect(iso.foreignExtensions('/ws', false)).toEqual([])
  })

  it('aborts shared-reference DAG bombs under 50ms while preserving valid JSON state', () => {
    let leaf: unknown = { v: 1 }
    for (let i = 0; i < 14; i += 1) {
      leaf = [leaf, leaf, leaf, leaf]
    }
    const start = performance.now()
    const res = validateArtifactStateJson(leaf)
    expect(performance.now() - start).toBeLessThan(50)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/byte limit/i)
    expect(validateArtifactStateJson(null)).toEqual({ ok: true, json: 'null', normalized: null })
  })

  it('waits for in-flight save before reload fetch and preserves saved null state', async () => {
    let resolveSave: (() => void) | undefined
    let getCalls = 0
    const callOrder: string[] = []
    vi.stubGlobal('openpi', {
      getSandboxedArtifact: vi.fn(async (id: string) => {
        getCalls += 1
        callOrder.push(`get:${getCalls}`)
        return {
          id,
          conversationId: 1,
          title: 'NullPad',
          version: getCalls,
          url: `/api/files/artifact/${id}`,
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
          state: null,
        }
      }),
      setSandboxedArtifactState: vi.fn(async () => {
        callOrder.push('save:start')
        await new Promise<void>((resolve) => {
          resolveSave = resolve
        })
        callOrder.push('save:end')
        return {
          id: 'art12345678',
          conversationId: 1,
          title: 'NullPad',
          version: 1,
          url: '/api/files/artifact/art12345678',
          createdAt: '2026-01-01',
          updatedAt: '2026-01-01',
          state: { saved: 1 },
        }
      }),
    })

    const { findByTitle, getByLabelText } = render(() => (
      <ArtifactPreview artifactId="art12345678" />
    ))
    const frame = (await findByTitle('Artifact: NullPad')) as HTMLIFrameElement
    const posted: Array<{ type: string; nonce: string; state: unknown }> = []
    const fakeWin = {
      postMessage: (msg: { type: string; nonce: string; state: unknown }) => posted.push(msg),
    } as unknown as Window
    Object.defineProperty(frame, 'contentWindow', { value: fakeWin, configurable: true })

    fireEvent.load(frame)
    expect(posted[0]?.state).toBeNull()

    window.dispatchEvent(
      new MessageEvent('message', {
        source: fakeWin,
        origin: 'null',
        data: { type: 'coca:artifact:setState', nonce: posted[0].nonce, state: { saved: 1 } },
      })
    )
    fireEvent.click(getByLabelText('Reload artifact'))
    await waitFor(() => expect(callOrder).toContain('save:start'))
    expect(getCalls).toBe(1)

    resolveSave?.()
    await waitFor(() => expect(getCalls).toBe(2))
    expect(callOrder).toEqual(['get:1', 'save:start', 'save:end', 'get:2'])
  })

  it('rejects mismatched Host, controlEnabled=false writes, and cross-conversation artifact access', async () => {
    const dir = makeTempDir('coca-art-auth-')
    const db = await openUnifiedDatabase(path.join(dir, 'coca.sqlite'))
    const devices = await RemoteDeviceStore.open(db.db)
    const auth = new RemoteAuth(devices)
    const fileSessions = new FileSessionStore()
    const pair = auth.beginPairing()
    const paired = await auth.pair(pair.code, 'web-auth', '127.0.0.1')
    if (!paired.ok) throw new Error('pair failed')
    const store = createArtifactStore(db.db)
    const art = await store.publish({ conversationId: 2, title: 'Other', html: '<p>x</p>' })
    const roRpc = createRpcDispatcher({
      methods: new Map(
        buildArtifactRpcMethods({
          artifactStore: store,
          isAuthorizedConversation: (id) => id === 2,
        })
      ),
      isControlEnabled: () => false,
      resolveDeviceRole: async () => 'owner',
    })
    expect(
      (
        await roRpc.dispatch(
          'artifact.setState',
          { id: art.id, state: {} },
          { deviceId: paired.device.id }
        )
      ).status
    ).toBe(403)
    expect(
      (await roRpc.dispatch('artifact.delete', { id: art.id }, { deviceId: paired.device.id }))
        .status
    ).toBe(403)
    const crossRpc = createRpcDispatcher({
      methods: new Map(
        buildArtifactRpcMethods({
          artifactStore: store,
          isAuthorizedConversation: (id) => id === 1,
        })
      ),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })
    expect(
      (await crossRpc.dispatch('artifact.get', { id: art.id }, { deviceId: paired.device.id }))
        .status
    ).toBe(404)
    expect(
      (
        await crossRpc.dispatch(
          'artifact.setState',
          { id: art.id, state: {} },
          { deviceId: paired.device.id }
        )
      ).status
    ).toBe(404)
    expect(
      (await crossRpc.dispatch('artifact.delete', { id: art.id }, { deviceId: paired.device.id }))
        .status
    ).toBe(404)

    const server = await startRemoteServer({
      auth,
      handlers: {},
      host: '127.0.0.1',
      port: 0,
      rpc: crossRpc,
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
      const cookie = `coca_file_session=${fileSessions.mint(paired.device.id).token}`
      expect(
        (await fetch(`http://127.0.0.1:${server.port}${art.url}`, { headers: { cookie } })).status
      ).toBe(404)
      const badHostStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: server.port,
            path: art.url,
            method: 'GET',
            headers: { Host: 'evil.example', Cookie: cookie },
          },
          (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
          }
        )
        req.on('error', reject)
        req.end()
      })
      expect(badHostStatus).toBe(403)
    } finally {
      await server.stop()
      await db.close()
    }
  })
})
