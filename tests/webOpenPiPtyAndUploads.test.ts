import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonRpcError, type DaemonClient } from '../src/lib/daemon/daemonClient'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import { createWebPtyClient } from '../src/lib/daemon/webOpenPiPty'
import { createWebSessionMethods } from '../src/lib/daemon/webOpenPiSession'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'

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
    if (this.closed) return
    this.closed = true
    this.readyState = FakeWebSocket.CLOSED
    queueMicrotask(() => this.emit('close'))
  }
}

function makeFakePtyHarness(
  rpcImpl: (method: string, params: Record<string, unknown>) => unknown,
  ticketImpl?: (ptyId: string) => Promise<ReturnType<typeof ticketReply>>
) {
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
    requestPtyAttachTicket: ticketImpl ?? vi.fn(async (ptyId: string) => ticketReply(ptyId)),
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

const ticketReply = (id: string) => ({
  ok: true as const,
  ticket: 't-123',
  expiresAt: Date.now() + 30_000,
  ttlSeconds: 30,
  ptyId: id,
  wsPath: `/api/v1/pty/${encodeURIComponent(id)}/attach`,
})
const ptyInfo = (id: string, cwd = '/repo') => ({
  id,
  cwd,
  cols: 80,
  rows: 24,
  createdAt: Date.now(),
  alive: true,
  exitCode: null,
})
const openAt = async (sockets: FakeWebSocket[], idx: number, p?: Promise<unknown>) => {
  await Promise.resolve()
  await Promise.resolve()
  const ws = sockets[idx]
  if (!ws) throw new Error(`expected socket ${idx}`)
  ws.readyState = FakeWebSocket.OPEN
  ws.emit('open')
  return { ws, id: (await p) as string }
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
    let seq = 0
    const { pty, rpc, sockets } = makeFakePtyHarness((method, params) =>
      method === 'pty.create'
        ? ptyInfo(`00000000-0000-4000-8000-00000000000${++seq}`, String(params.cwd ?? '/repo'))
        : { killed: true }
    )

    await expect(pty.create('/repo', 80, 24)).rejects.toThrow(/control mode/i)
    setRuntimeCapabilities({ controlEnabled: true })
    flush()
    const { ws, id } = await openAt(sockets, 0, pty.create('/repo', 80, 24))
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

    const { ws: ws2, id: id2 } = await openAt(sockets, 1, pty.create('/repo', 80, 24))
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
    const requestUploadTicket = vi.fn(STUB_DAEMON_TICKET_METHODS.requestUploadTicket)
    const uploadTicketBytes = vi.fn(STUB_DAEMON_TICKET_METHODS.uploadTicketBytes)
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
    const state = Object.assign(createWebTabState(client as unknown as DaemonClient), {
      activeConversationId: 42,
      activeCwd: '/repo',
    })
    const methods = createWebSessionMethods(state, async () => ({ cancelled: true }))
    await methods.prompt('look', undefined, [
      { data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), mimeType: 'image/png' },
    ])
    expect(requestUploadTicket).toHaveBeenCalledTimes(1)
    expect(uploadTicketBytes).toHaveBeenCalledTimes(1)
    expect(rpcCalls[0]?.method).toBe('sessions.prompt')
    expect(rpcCalls[0]?.params.uploadIds).toEqual(['stub-upload-id-0123456789abcdef'])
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
    sockets[0]?.emit('close')
    await expect(failCreate).rejects.toThrow(/Failed to connect/)
    expect(rpc).toHaveBeenCalledWith('pty.kill', { ptyId })
    expect(sockets).toHaveLength(1)

    const { ws: ws1 } = await openAt(sockets, 1, pty.attach(ptyId))
    const { ws: ws2 } = await openAt(sockets, 2, pty.attach(ptyId))
    expect(ws1.closed).toBe(true)
    ws2.emit('message', { data: JSON.stringify({ type: 'data', data: 'stale' }) })
    ws2.emit('close')
    const { ws: ws3 } = await openAt(sockets, 3, pty.attach(ptyId))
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

  it('reconnects surviving PTY on dropped WS, clears before replay, cancels on close, and exits on 404', async () => {
    vi.useFakeTimers()
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    flush()
    const ptyId = '00000000-0000-4000-8000-000000000055'
    let failTicket = false
    const { pty, rpc, sockets } = makeFakePtyHarness(
      () => ptyInfo(ptyId),
      async (id) => {
        if (failTicket) throw new DaemonRpcError(404, 'pty_not_found')
        return ticketReply(id)
      }
    )
    const data: string[] = []
    const exits: number[] = []
    pty.onData((p) => data.push(p.data))
    pty.onExit((p) => exits.push(p.code))
    const { ws: ws1 } = await openAt(sockets, 0, pty.create('/repo', 90, 30))
    pty.resize(ptyId, 120, 40)
    ws1.emit('close')
    expect(exits).toEqual([])
    await vi.advanceTimersByTimeAsync(500)
    const { ws: ws2 } = await openAt(sockets, 1)
    expect(ws2.sent.some((s) => s.includes('"cols":120') && s.includes('"rows":40'))).toBe(true)
    ws2.emit('message', { data: JSON.stringify({ type: 'data', data: 'REPLAY' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(data).toEqual(['\x1b[2J\x1b[HREPLAY'])
    ws2.emit('close')
    failTicket = true
    await vi.advanceTimersByTimeAsync(500)
    expect(exits).toEqual([-1])
    failTicket = false
    const { ws: ws3 } = await openAt(sockets, 2, pty.attach(ptyId))
    ws3.emit('close')
    pty.close(ptyId)
    expect(rpc).toHaveBeenCalledWith('pty.kill', { ptyId })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sockets).toHaveLength(3)
    pty.dispose()
  })

  it('cancels in-flight reconnect when close(id) runs while ticket fetch is pending', async () => {
    vi.useFakeTimers()
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    flush()
    const ptyId = '00000000-0000-4000-8000-000000000066'
    const deferred: { reject?: (e: Error) => void } = {}
    let calls = 0
    const { pty, sockets } = makeFakePtyHarness(
      () => ptyInfo(ptyId),
      async (id) => {
        calls += 1
        return calls === 2
          ? new Promise((_, reject) => (deferred.reject = reject))
          : ticketReply(id)
      }
    )
    const exits: number[] = []
    pty.onExit((p) => exits.push(p.code))
    const { ws } = await openAt(sockets, 0, pty.create('/repo', 80, 24))
    ws.emit('close')
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toBe(2)
    pty.close(ptyId)
    deferred.reject?.(new DaemonRpcError(404, 'pty_not_found'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect({ exits, calls }).toEqual({ exits: [], calls: 2 })
    const c2 = pty.attach(ptyId)
    await Promise.resolve()
    pty.close(ptyId)
    sockets[1]?.emit('open')
    await expect(c2).rejects.toThrow(/disposed/i)
    await vi.advanceTimersByTimeAsync(5_000)
    expect({ exits, calls }).toEqual({ exits: [], calls: 3 })
    pty.dispose()
  })
})
