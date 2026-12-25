import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServerResponse } from 'node:http'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it } from 'vitest'
import { serveAuthorizedArtifactRequest } from '../daemon/artifactServe'
import { buildArtifactRpcMethods } from '../daemon/rpc/artifactMethods'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { createArtifactBridgeNonce, parseArtifactBridgeMessage } from '../src/lib/artifactBridge'
import { artifactUpdateSchema } from '../src/lib/ipc/artifacts'
import {
  ARTIFACT_MAX_HTML_BYTES,
  validateArtifactStateJson,
} from '../src/lib/ipc/sandboxedArtifacts'
import { createCocaArtifactExtension } from '../server/pi/durable/artifacts'
import { openMultiDurableHarness } from '../server/pi/durable/multiHarness'
import { createArtifactStore } from '../server/services/artifactStore'
import { openUnifiedDatabase } from '../server/services/unifiedDb'
import { SessionIndexStore } from '../server/session/sessionIndex'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function captureResponse() {
  let status = 0
  let headers: Record<string, string | number> = {}
  const chunks: Buffer[] = []
  const res = {
    writeHead(code: number, hdrs: Record<string, string | number>) {
      status = code
      headers = hdrs
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        chunks.push(Buffer.from(chunk))
      }
    },
  }
  return {
    res: res as unknown as ServerResponse,
    get: () => ({ status, headers, body: Buffer.concat(chunks).toString('utf8') }),
  }
}

describe('coca.artifact persisted sandboxed artifacts', () => {
  it('keeps existing todo artifactUpdateSchema intact', () => {
    expect(artifactUpdateSchema.parse({ todoFiles: [], timestamp: 123 }).timestamp).toBe(123)
  })

  it('validates state size, depth, and rejects prototype keys', () => {
    expect(validateArtifactStateJson({ count: 1, nested: ['ok'] }).ok).toBe(true)
    const shared = { ok: true }
    expect(validateArtifactStateJson({ a: shared, b: shared }).ok).toBe(true)
    expect(validateArtifactStateJson(undefined).ok).toBe(false)
    expect(validateArtifactStateJson(null).ok).toBe(true)
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown
    expect(validateArtifactStateJson(protoPayload).ok).toBe(false)
    expect(validateArtifactStateJson({ constructor: {} }).ok).toBe(false)
    let deep: unknown = 'leaf'
    for (let i = 0; i < 18; i += 1) deep = { child: deep }
    expect(validateArtifactStateJson(deep).ok).toBe(false)
    expect(validateArtifactStateJson({ big: 'x'.repeat(70 * 1024) }).ok).toBe(false)
  })

  it('enforces strict opaque-origin postMessage bridge sender, origin, nonce, and action checks', () => {
    const iframeWin = {} as Window
    const otherIframeWin = {} as Window
    const nonce = createArtifactBridgeNonce()
    expect(
      parseArtifactBridgeMessage(
        { source: otherIframeWin, origin: 'null', data: { type: 'coca:artifact:getState', nonce } },
        iframeWin,
        nonce
      )
    ).toBeNull()
    expect(
      parseArtifactBridgeMessage(
        {
          source: iframeWin,
          origin: 'https://evil.example',
          data: { type: 'coca:artifact:getState', nonce },
        },
        iframeWin,
        nonce
      )
    ).toBeNull()
    expect(
      parseArtifactBridgeMessage(
        {
          source: iframeWin,
          origin: 'null',
          data: { type: 'coca:artifact:getState', nonce: 'wrong-nonce-123456' },
        },
        iframeWin,
        nonce
      )
    ).toBeNull()
    expect(
      parseArtifactBridgeMessage(
        { source: iframeWin, origin: 'null', data: { type: 'coca:artifact:exec', nonce } },
        iframeWin,
        nonce
      )
    ).toBeNull()
    expect(
      parseArtifactBridgeMessage(
        { source: iframeWin, origin: 'null', data: { type: 'coca:artifact:setState', nonce } },
        iframeWin,
        nonce
      )
    ).toBeNull()
    expect(
      parseArtifactBridgeMessage(
        {
          source: iframeWin,
          origin: 'null',
          data: { type: 'coca:artifact:setState', nonce, state: { step: 2 } },
        },
        iframeWin,
        nonce
      )
    ).toEqual({ type: 'setState', state: { step: 2 } })
  })

  it('stores HTML outside pi_entries, serves with strict CSP, supports RPC state updates, and purges on delete', async () => {
    const dir = makeTempDir('coca-artifact-')
    const dbPath = path.join(dir, 'coca.sqlite')
    const secretHtml = '<!doctype html><html><body>UNIQUE_HTML_PAYLOAD_XYZ</body></html>'
    let convId = 0
    let artifactId = ''

    const db1 = await openUnifiedDatabase(dbPath)
    try {
      const store = createArtifactStore(db1.db)
      const index = await SessionIndexStore.open(db1.db)
      await expect(
        store.publish({
          conversationId: 1,
          title: 'Too big',
          html: 'a'.repeat(ARTIFACT_MAX_HTML_BYTES + 1),
        })
      ).rejects.toThrow(/byte limit/)

      const ext = createCocaArtifactExtension(store)
      expect(ext.name).toBe('coca.artifact')
      expect(ext.tools?.every((t) => t.deferred === true)).toBe(true)
      expect(ext.tools?.every((t) => t.callers?.join(',') === 'model')).toBe(true)

      const faux = fauxProvider()
      faux.setResponses([
        () =>
          fauxAssistantMessage(
            [fauxToolCall('tool_search', { query: 'artifact_publish' }, { id: 'ts1' })],
            { stopReason: 'toolUse' as const }
          ),
        () =>
          fauxAssistantMessage(
            [
              fauxToolCall(
                'artifact_publish',
                { title: 'Glyph Pad', html: secretHtml, initialState: { grid: [1, 0] } },
                { id: 'c1' }
              ),
            ],
            { stopReason: 'toolUse' as const }
          ),
        () => fauxAssistantMessage('Published your artifact.', { stopReason: 'stop' as const }),
      ])
      const models = createModels()
      models.setProvider(faux.provider)
      const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

      const harness = await openMultiDurableHarness({
        storage: db1.storage,
        models,
        artifactStore: store,
        sandbox: 'off',
        policy: false,
        codemode: false,
        subagents: false,
      })
      try {
        const created = await harness.createConversation({ cwd: dir, model: modelRef })
        convId = created.conversationId
        const nowIso = new Date().toISOString()
        await index.upsertWorkspace(dir)
        await index.upsertDurableSession({
          path: `durable://${convId}`,
          sessionId: `durable-${convId}`,
          cwd: dir,
          workspacePath: dir,
          title: 'Artifact test',
          createdAt: nowIso,
          updatedAt: nowIso,
          durableConversationId: convId,
          rootConversationId: convId,
        })
        await harness.prompt(convId, 'build a glyph pad')
        const listed = await store.list(convId)
        expect(listed).toHaveLength(1)
        artifactId = listed[0].id
        expect(listed[0].version).toBe(1)

        // Confirm artifact_publish toolResult / details / structuredOutput never echo HTML bytes.
        const entryRows = await db1.db.all<{ raw: string }>(
          'select record as raw from pi_entries where conversation_id = ?',
          convId
        )
        const nonAssistantRows = entryRows.filter((row) => {
          const parsed = JSON.parse(String(row.raw)) as { kind?: string }
          return parsed.kind !== 'pi.assistant'
        })
        expect(nonAssistantRows.length).toBeGreaterThan(0)
        expect(
          nonAssistantRows.some((row) => String(row.raw).includes('UNIQUE_HTML_PAYLOAD_XYZ'))
        ).toBe(false)

        // Verify artifact.setState RPC enforces mutate access and updates state.
        const rpc = createRpcDispatcher({
          methods: new Map(
            buildArtifactRpcMethods({
              artifactStore: store,
              isAuthorizedConversation: (id) => id === convId,
            })
          ),
          isControlEnabled: () => true,
          resolveDeviceRole: async () => 'owner',
        })
        const updated = await rpc.dispatch(
          'artifact.setState',
          { id: artifactId, state: { grid: [0, 1] } },
          { deviceId: 1 }
        )
        expect(updated.status).toBe(200)
        expect((await store.get(artifactId))?.state).toEqual({ grid: [0, 1] })

        // Serve allowed for active conversation with strict CSP.
        const okCap = captureResponse()
        await serveAuthorizedArtifactRequest(
          { artifactStore: store, isAuthorizedConversation: (id) => id === convId },
          artifactId,
          okCap.res
        )
        const okRes = okCap.get()
        expect(okRes.status).toBe(200)
        expect(okRes.headers['content-security-policy']).toContain('sandbox allow-scripts;')
        expect(okRes.headers['content-security-policy']).toContain("connect-src 'none'")
        expect(okRes.headers['x-content-type-options']).toBe('nosniff')
        expect(okRes.headers['referrer-policy']).toBe('no-referrer')
        expect(okRes.body).toContain('UNIQUE_HTML_PAYLOAD_XYZ')

        // Deny unauthorized / deleted conversation.
        const deniedCap = captureResponse()
        await serveAuthorizedArtifactRequest(
          { artifactStore: store, isAuthorizedConversation: () => false },
          artifactId,
          deniedCap.res
        )
        expect(deniedCap.get().status).toBe(404)
      } finally {
        await harness.close()
      }

      // Soft-delete session, reopen DB -> startup purge must delete conversation_artifacts rows.
      await db1.db.run(
        'update sessions set deleted_at = ? where durable_conversation_id = ?',
        new Date().toISOString(),
        convId
      )
      await db1.storage.close(BACKGROUND_CONTEXT).catch(() => undefined)
    } finally {
      await db1.close()
    }

    const db2 = await openUnifiedDatabase(dbPath)
    try {
      const store2 = createArtifactStore(db2.db)
      expect(await store2.get(artifactId)).toBeNull()
    } finally {
      await db2.close()
    }
  })
})
