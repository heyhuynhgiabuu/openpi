import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { createWebPtyClient } from '../src/lib/daemon/webOpenPiPty'
import { createWebSessionMethods } from '../src/lib/daemon/webOpenPiSession'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'

class FakeWebSocket {
  static OPEN = 1
  static CLOSED = 3
  readyState = 0
  sent: string[] = []
  closed = false
  private listeners = new Map<string, Array<(ev: unknown) => void>>()

  constructor(readonly url: string) {}

  addEventListener(type: string, cb: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(cb)
    this.listeners.set(type, list)
  }

  emit(type: string, ev: unknown = {}) {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(ev)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.closed = true
    this.readyState = FakeWebSocket.CLOSED
  }
}

afterEach(() => {
  resetRuntimeCapabilities()
  vi.useRealTimers()
})

describe('webOpenPiPty & webOpenPiUploads', () => {
  it('buffers early data/exit until macrotask flush, chunks >16KiB pastes, and gates read-only mode', async () => {
    vi.useFakeTimers()
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: false })
    flush()
    const sockets: FakeWebSocket[] = []
    class TrackedWs extends FakeWebSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    }
    let seq = 0
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'pty.create') {
        seq += 1
        return {
          id: `00000000-0000-4000-8000-00000000000${seq}`,
          cwd: String(params.cwd ?? '/repo'),
          cols: 80,
          rows: 24,
          createdAt: Date.now(),
          alive: true,
          exitCode: null,
        }
      }
      return { killed: true }
    })
    const fakeClient = {
      rpc,
      requestPtyAttachTicket: vi.fn(async (ptyId: string) => ({
        ok: true as const,
        ticket: 't-123',
        expiresAt: Date.now() + 30_000,
        ttlSeconds: 30,
        ptyId,
        wsPath: `/api/v1/pty/${encodeURIComponent(ptyId)}/attach`,
      })),
      buildPtyAttachWsUrl: (ptyId: string, ticket: string) =>
        `ws://localhost:8788/api/v1/pty/${encodeURIComponent(ptyId)}/attach?ticket=${ticket}`,
    }
    const pty = createWebPtyClient(
      // SAFETY: test double supplies only ticket methods called by `createWebPtyClient`.
      fakeClient as unknown as DaemonClient,
      // SAFETY: fake WebSocket implements the subset exercised by `createWebPtyClient`.
      { webSocketCtor: TrackedWs as unknown as typeof WebSocket }
    )

    await expect(pty.create('/repo', 80, 24)).rejects.toThrow(/control mode/i)

    setRuntimeCapabilities({ controlEnabled: true })
    flush()
    const createPromise = pty.create('/repo', 80, 24)
    await Promise.resolve()
    await Promise.resolve()
    expect(sockets).toHaveLength(1)
    const ws = sockets[0]
    if (!ws) throw new Error('Expected first fake WebSocket')
    ws.readyState = FakeWebSocket.OPEN
    ws.emit('open')
    const id = await createPromise

    // Emit prompt and immediate exit BEFORE listeners run inside `.then()`.
    ws.emit('message', { data: JSON.stringify({ type: 'data', data: 'early$' }) })
    ws.emit('message', { data: JSON.stringify({ type: 'exit', code: 7 }) })
    ws.emit('close')

    const seenData: string[] = []
    const seenExit: number[] = []
    pty.onData((p) => {
      if (p.id === id) seenData.push(p.data)
    })
    pty.onExit((p) => {
      if (p.id === id) seenExit.push(p.code)
    })

    await vi.runAllTimersAsync()
    expect(seenData).toEqual(['early$'])
    expect(seenExit).toEqual([7])

    // Chunk >16 KiB paste into multiple JSON frames on a live socket.
    const create2 = pty.create('/repo', 80, 24)
    await Promise.resolve()
    await Promise.resolve()
    expect(sockets).toHaveLength(2)
    const ws2 = sockets[1]
    if (!ws2) throw new Error('Expected second fake WebSocket')
    ws2.readyState = FakeWebSocket.OPEN
    ws2.emit('open')
    const id2 = await create2
    pty.write(id2, `${'x'.repeat(8_191)}😀${'y'.repeat(9_000)}`)
    expect(ws2.sent.length).toBe(3)
    for (const raw of ws2.sent) {
      const parsed = JSON.parse(raw) as { type: string; data: string }
      expect(parsed.type).toBe('data')
      expect(parsed.data.length).toBeLessThanOrEqual(8_192)
      const lastCode = parsed.data.charCodeAt(parsed.data.length - 1)
      expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true)
    }

    pty.dispose()
    expect(ws2.closed).toBe(true)
    expect(rpc).not.toHaveBeenCalledWith('pty.kill', expect.anything())
    expect(ws2.sent.some((s) => s.includes('"type":"close"'))).toBe(false)
  })

  it('closes connecting sockets and rejects pending create() on dispose()', async () => {
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    flush()
    const sockets: FakeWebSocket[] = []
    class TrackedWs extends FakeWebSocket {
      constructor(url: string) {
        super(url)
        sockets.push(this)
      }
    }
    const fakeClient = {
      rpc: vi.fn(async () => ({
        id: '00000000-0000-4000-8000-000000000099',
        cwd: '/repo',
        cols: 80,
        rows: 24,
        createdAt: Date.now(),
        alive: true,
        exitCode: null,
      })),
      requestPtyAttachTicket: vi.fn(async (ptyId: string) => ({
        ok: true as const,
        ticket: 't-pending',
        expiresAt: Date.now() + 30_000,
        ttlSeconds: 30,
        ptyId,
        wsPath: `/api/v1/pty/${encodeURIComponent(ptyId)}/attach`,
      })),
      buildPtyAttachWsUrl: (ptyId: string, ticket: string) =>
        `ws://localhost:8788/api/v1/pty/${encodeURIComponent(ptyId)}/attach?ticket=${ticket}`,
    }
    const pty = createWebPtyClient(
      // SAFETY: test double supplies only ticket methods called by `createWebPtyClient`.
      fakeClient as unknown as DaemonClient,
      // SAFETY: fake WebSocket implements the subset exercised by `createWebPtyClient`.
      { webSocketCtor: TrackedWs as unknown as typeof WebSocket }
    )
    const pending = pty.create('/repo', 80, 24)
    await Promise.resolve()
    await Promise.resolve()
    expect(sockets).toHaveLength(1)
    pty.dispose()
    await expect(pending).rejects.toThrow(/disposed/i)
    expect(sockets[0]?.closed).toBe(true)
  })

  it('uploads prompt images via upload tickets and sends uploadIds over sessions.prompt', async () => {
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestUploadTicket = vi.fn(async () => ({
      ok: true as const,
      ticket: 'up-ticket-1',
      uploadUrl: '/api/uploads/up-ticket-1',
      expiresAt: Date.now() + 30_000,
      ttlSeconds: 30,
      maxBytes: 12,
    }))
    const uploadTicketBytes = vi.fn(async () => ({
      ok: true as const,
      uploadId: 'uploaded-id-123456',
      mimeType: 'image/png',
      size: 4,
    }))
    const client = {
      baseUrl: 'http://127.0.0.1:8788',
      requestUploadTicket,
      uploadTicketBytes,
      rpc: vi.fn(async (method: string, params: Record<string, unknown>) => {
        rpcCalls.push({ method, params })
        return { ok: true }
      }),
    }
    // SAFETY: test double supplies only methods exercised by `prompt`.
    const state = createWebTabState(client as unknown as DaemonClient)
    state.activeConversationId = 42
    state.activeCwd = '/repo'
    const methods = createWebSessionMethods(state, async () => ({ cancelled: true }))

    await methods.prompt('look', undefined, [
      { data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), mimeType: 'image/png' },
    ])

    expect(requestUploadTicket).toHaveBeenCalledTimes(1)
    expect(uploadTicketBytes).toHaveBeenCalledTimes(1)
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.method).toBe('sessions.prompt')
    expect(rpcCalls[0]?.params.uploadIds).toEqual(['uploaded-id-123456'])
    expect(rpcCalls[0]?.params.images).toBeUndefined()
  })
})
