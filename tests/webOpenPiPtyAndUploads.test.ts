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

function makeFakePtyHarness(rpcImpl: (method: string, params: Record<string, unknown>) => unknown) {
  const sockets: FakeWebSocket[] = []
  class TrackedWs extends FakeWebSocket {
    constructor(url: string) {
      super(url)
      sockets.push(this)
    }
  }
  const rpc = vi.fn(async (method: string, params: Record<string, unknown>) =>
    rpcImpl(method, params)
  )
  const client = {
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
    // SAFETY: test double supplies only methods called by `createWebPtyClient`.
    client as unknown as DaemonClient,
    // SAFETY: fake WebSocket implements the subset exercised by `createWebPtyClient`.
    { webSocketCtor: TrackedWs as unknown as typeof WebSocket }
  )
  return { pty, rpc, sockets }
}

const ptyInfo = (id: string, cwd = '/repo') => ({
  id,
  cwd,
  cols: 80,
  rows: 24,
  createdAt: Date.now(),
  alive: true,
  exitCode: null,
})

afterEach(() => {
  resetRuntimeCapabilities()
  vi.useRealTimers()
})

describe('webOpenPiPty & webOpenPiUploads', () => {
  it('buffers early data/exit until macrotask flush, chunks >16KiB pastes, and gates read-only mode', async () => {
    vi.useFakeTimers()
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: false })
    flush()
    let seq = 0
    const { pty, rpc, sockets } = makeFakePtyHarness((method, params) =>
      method === 'pty.create'
        ? ptyInfo(`00000000-0000-4000-8000-00000000000${++seq}`, String(params.cwd ?? '/repo'))
        : { killed: true }
    )

    await expect(pty.create('/repo', 80, 24)).rejects.toThrow(/control mode/i)
    setRuntimeCapabilities({ controlEnabled: true })
    flush()
    const createPromise = pty.create('/repo', 80, 24)
    await Promise.resolve()
    await Promise.resolve()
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
    pty.onData((p) => p.id === id && seenData.push(p.data))
    pty.onExit((p) => p.id === id && seenExit.push(p.code))
    await vi.runAllTimersAsync()
    expect(seenData).toEqual(['early$'])
    expect(seenExit).toEqual([7])

    const create2 = pty.create('/repo', 80, 24)
    await Promise.resolve()
    await Promise.resolve()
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
    const { pty, sockets } = makeFakePtyHarness(() =>
      ptyInfo('00000000-0000-4000-8000-000000000099')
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
    expect(rpcCalls[0]?.method).toBe('sessions.prompt')
    expect(rpcCalls[0]?.params.uploadIds).toEqual(['uploaded-id-123456'])
    expect(rpcCalls[0]?.params.images).toBeUndefined()
  })

  it('kills orphan PTY on attach failure, replaces duplicate attach WS, lists PTYs, and kills detached ids', async () => {
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    flush()
    const ptyId = '00000000-0000-4000-8000-000000000077'
    const { pty, rpc, sockets } = makeFakePtyHarness((method) =>
      method === 'pty.create' ? ptyInfo(ptyId) : method === 'pty.list' ? [] : { killed: true }
    )
    const failCreate = pty.create('/repo', 80, 24)
    await Promise.resolve()
    await Promise.resolve()
    sockets[0]?.emit('error')
    await expect(failCreate).rejects.toThrow(/Failed to connect/)
    expect(rpc).toHaveBeenCalledWith('pty.kill', { ptyId })

    const a1 = pty.attach(ptyId)
    await Promise.resolve()
    const ws1 = sockets[1]
    if (!ws1) throw new Error('Expected ws1')
    ws1.readyState = FakeWebSocket.OPEN
    ws1.emit('open')
    await a1
    // Live duplicate attach closes ws1 without calling pty.kill.
    const a2 = pty.attach(ptyId)
    await Promise.resolve()
    const ws2 = sockets[2]
    if (!ws2) throw new Error('Expected ws2')
    ws2.readyState = FakeWebSocket.OPEN
    ws2.emit('open')
    await a2
    expect(ws1.closed).toBe(true)
    // Pre-flush close on ws2 followed by ws3 must drop stale ws2 output and keep ws3 live.
    ws2.emit('message', { data: JSON.stringify({ type: 'data', data: 'stale' }) })
    ws2.emit('close')
    const a3 = pty.attach(ptyId)
    await Promise.resolve()
    const ws3 = sockets[3]
    if (!ws3) throw new Error('Expected ws3')
    ws3.readyState = FakeWebSocket.OPEN
    ws3.emit('open')
    await a3
    const seen: string[] = []
    pty.onData((p) => seen.push(p.data))
    await new Promise((r) => setTimeout(r, 10))
    expect(seen).toEqual([])
    pty.write(ptyId, 'hi')
    expect(ws3.sent.some((s) => s.includes('hi'))).toBe(true)
    expect(await pty.list()).toEqual([])
    expect(rpc).toHaveBeenCalledWith('pty.list', {}, expect.anything())
    pty.close('00000000-0000-4000-8000-000000000088')
    expect(rpc).toHaveBeenCalledWith('pty.kill', { ptyId: '00000000-0000-4000-8000-000000000088' })
    pty.dispose()
  })
})
