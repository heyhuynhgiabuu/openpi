import http from 'node:http'
import type { ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { defineRpcMethod, PROMPT_RPC_MAX_BODY_BYTES, RpcError } from '../daemon/rpc/types'
import { RemoteAuth } from '../electron/remote/auth'
import { clearPending } from '../electron/remote/extensionUiBridge'
import { GateRegistry } from '../electron/remote/gates'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { SseHub } from '../electron/remote/sse'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'

const servers: RunningRemoteServer[] = []

afterEach(async () => {
  clearPending()
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await s.stop()
  }
})

function makeInMemoryAuth() {
  let nextId = 1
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
      const id = nextId++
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
    touch: async (id: number, now: Date) => {
      const row = rows.find((r) => r.id === id)
      if (row) row.lastSeenAt = now.toISOString()
    },
    findActiveByHash: async (hash: string) =>
      rows.find((r) => r.tokenHash === hash && r.revokedAt === null) ?? null,
    revoke: async (id: number, now: Date) => {
      const row = rows.find((r) => r.id === id)
      if (!row || row.revokedAt !== null) return false
      row.revokedAt = now.toISOString()
      return true
    },
  }
  // SAFETY: fake store implements every method invoked by `RemoteAuth`.
  return new RemoteAuth(store as unknown as ConstructorParameters<typeof RemoteAuth>[0])
}

function sendRaw(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      let buf = ''
      res.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
      })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, json: JSON.parse(buf) as Record<string, unknown> })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function makeFakeSseResponse() {
  const emitter = new EventEmitter()
  const chunks: string[] = []
  const res = Object.assign(emitter, {
    writableLength: 0,
    write(chunk: string) {
      chunks.push(chunk)
      return true
    },
    destroy() {
      emitter.emit('close')
    },
  })
  // SAFETY: fake SSE stream implements only `on`, `write`, `writableLength`, and `destroy`.
  return { res: res as unknown as ServerResponse, chunks }
}

describe('POST /api/rpc/:method security and per-method limits', () => {
  it('enforces 401/501/403 before body read and applies per-method maxBodyBytes', async () => {
    const auth = makeInMemoryAuth()
    const pairing = auth.beginPairing()
    const paired = await auth.pair(pairing.code, 'web', '127.0.0.1')
    if (!paired.ok) throw new Error('expected pairing to succeed')
    let controlEnabled = false
    const methods = new Map([
      [
        'sessions.prompt',
        defineRpcMethod({
          access: 'mutate',
          maxBodyBytes: PROMPT_RPC_MAX_BODY_BYTES,
          schema: z.object({ text: z.string().min(1) }).strict(),
          handler: ({ text }) => ({ len: text.length }),
        }),
      ],
      [
        'prefs.set',
        defineRpcMethod({
          access: 'read',
          maxBodyBytes: 1024,
          schema: z.object({ key: z.string() }).strict(),
          handler: ({ key }) => {
            if (key.startsWith('remote.')) throw new RpcError(403, 'forbidden_pref_key')
            return { key }
          },
        }),
      ],
    ])
    const rpc = createRpcDispatcher({ methods, isControlEnabled: () => controlEnabled })
    const server = await startRemoteServer({ auth, handlers: {}, port: 0, host: '127.0.0.1', rpc })
    servers.push(server)
    const originHeaders = {
      authorization: `Bearer ${paired.deviceToken}`,
      origin: `http://127.0.0.1:${server.port}`,
      'content-type': 'application/json',
    }

    const oversized = JSON.stringify({ text: 'a'.repeat(100_000) })
    const noAuth = { 'content-type': 'application/json', origin: originHeaders.origin }
    const unauth = await sendRaw(server.port, 'POST', '/api/rpc/sessions.prompt', noAuth, oversized)
    expect(unauth.status).toBe(401)
    const unknown = await sendRaw(
      server.port,
      'POST',
      '/api/rpc/nope.method',
      originHeaders,
      oversized
    )
    expect(unknown.status).toBe(501)
    const denied = await sendRaw(
      server.port,
      'POST',
      '/api/rpc/sessions.prompt',
      originHeaders,
      oversized
    )
    expect(denied.status).toBe(403)
    expect(denied.json.error).toBe('remote_control_disabled')
    // Pair route keeps its strict 64 KB cap.
    expect((await sendRaw(server.port, 'POST', '/api/pair', noAuth, oversized)).status).toBe(413)
    controlEnabled = true
    const allowed = await sendRaw(
      server.port,
      'POST',
      '/api/rpc/sessions.prompt',
      originHeaders,
      oversized
    )
    expect(allowed.status).toBe(200)
    expect(allowed.json).toEqual({ ok: true, data: { len: 100_000 } })
    const forbiddenPref = await sendRaw(
      server.port,
      'POST',
      '/api/rpc/prefs.set',
      originHeaders,
      JSON.stringify({ key: 'remote.enabled' })
    )
    expect(forbiddenPref.status).toBe(403)
    expect(forbiddenPref.json.error).toBe('forbidden_pref_key')
  })
})

describe('DaemonUiEventController and multi-client SseHub isolation', () => {
  it('enforces controlEnabled on ask_question custom Other, returns 409/410, and isolates pinned SSE streams', async () => {
    const registry = new GateRegistry()
    const uiEvents = createDaemonUiEventController(registry)
    const listeners = new Map<number, (event: Record<string, unknown>) => void>()
    const hub = new SseHub(registry, Date.now, undefined, undefined, undefined, {
      subscribeConversationEvents: async (id, listener) => {
        listeners.set(id, listener)
        return async () => {
          listeners.delete(id)
        }
      },
      getPendingExtensionUiRequests: () => uiEvents.getPendingRequests(),
    })
    uiEvents.bindHub(hub)
    hub.start()

    const resolveHost = vi.fn(() => true)
    // SAFETY: fake host implements only `resolveExtensionUi`.
    const fakeHost = { resolveExtensionUi: resolveHost } as unknown as Parameters<
      typeof uiEvents.handleRuntimeMessage
    >[1] extends () => infer H
      ? NonNullable<H>
      : never
    const askReq: ExtensionUiRequest = {
      id: 'gate:ask-1',
      method: 'ask_question',
      title: 'Pick mode',
      questions: [{ question: 'Which lane?', options: ['Fast', 'Safe'] }],
    }
    uiEvents.handleRuntimeMessage({ type: 'extension_ui_request', request: askReq }, () => fakeHost)

    const globalClient = makeFakeSseResponse()
    const conv1 = makeFakeSseResponse()
    const conv2 = makeFakeSseResponse()
    hub.attach(globalClient.res, 1)
    hub.attachConversation(conv1.res, 1, 1)
    hub.attachConversation(conv2.res, 2, 2)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(globalClient.chunks.join('')).toContain('event: extension_ui_request')
    listeners.get(1)?.({ type: 'turn_start', marker: 'ONE' })
    listeners.get(2)?.({ type: 'extension_error', error: 'TWO' })
    expect(conv1.chunks.join('')).toContain('ONE')
    expect(conv1.chunks.join('')).not.toContain('TWO')
    expect(conv2.chunks.join('')).toContain('TWO')
    expect(conv2.chunks.join('')).not.toContain('ONE')

    hub.broadcastActivityUpdate({ conversationId: 1 })
    hub.broadcastNotificationsChanged({ items: [], unreadCount: 1 })
    hub.broadcastSessionIndexUpdated()
    const globalText = globalClient.chunks.join('')
    expect(globalText).toContain('event: activity_update')
    expect(globalText).toContain('event: notifications_update')
    expect(globalText).toContain('event: session_index_updated')
    expect(conv1.chunks.join('')).not.toContain('event: activity_update')

    const customOther = uiEvents.resolveWebExtensionUi(
      {
        id: 'gate:ask-1',
        value: JSON.stringify({
          answers: [{ questionIndex: 0, selected: [], other: 'custom free text' }],
        }),
      },
      { controlEnabled: false, resolveHost: () => fakeHost }
    )
    expect(customOther.status).toBe(403)

    const preset = uiEvents.resolveWebExtensionUi(
      {
        id: 'gate:ask-1',
        value: JSON.stringify({
          answers: [{ questionIndex: 0, selected: ['Fast'] }],
        }),
      },
      { controlEnabled: false, resolveHost: () => fakeHost }
    )
    expect(preset.status).toBe(200)
    expect(resolveHost).toHaveBeenCalledTimes(1)

    expect(
      uiEvents.resolveWebExtensionUi(
        { id: 'gate:ask-1', cancelled: true },
        { controlEnabled: true, resolveHost: () => fakeHost }
      ).status
    ).toBe(409)
    expect(
      uiEvents.resolveWebExtensionUi(
        { id: 'gate:missing', cancelled: true },
        { controlEnabled: true, resolveHost: () => fakeHost }
      ).status
    ).toBe(410)
    expect(globalClient.chunks.join('')).toContain('event: extension_ui_dismissed')

    hub.stop()
    uiEvents.clear()
  })
})
