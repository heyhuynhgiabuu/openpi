import { render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentReviewChanges } from '../src/hooks/useAgentReviewChanges'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import { resetRuntimeCapabilities } from '../src/lib/daemon/runtimeCapabilities'
import type { SseFrame } from '../src/lib/daemon/sseStream'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'
import type { AgentReviewChange } from '../src/lib/ipc'

const makeChange = (id: string): AgentReviewChange => ({
  id,
  path: `${id}.ts`,
  toolCallId: `t-${id}`,
  toolName: 'write',
  status: 'modified',
  createdAt: 1,
  diff: '@@ -1 +1 @@\n-a\n+b',
  beforeContent: 'a',
  afterContent: 'b',
  totalAdded: 1,
  totalRemoved: 1,
  truncated: false,
  hunks: [],
})

afterEach(() => {
  resetRuntimeCapabilities()
  vi.restoreAllMocks()
})

function makeRaceHarness() {
  const globalRef: { handler: ((frame: SseFrame) => void) | null } = { handler: null }
  const pendingList: Array<(value: unknown) => void> = []
  const pendingKeep: Array<(value: unknown) => void> = []
  const rpc = vi.fn(
    (
      method: string,
      params?: Record<string, unknown>,
      schema?: { parse: (v: unknown) => unknown }
    ) => {
      if (method === 'agentReview.list') {
        return new Promise((resolve) => {
          pendingList.push((val) => resolve(schema ? schema.parse(val) : val))
        })
      }
      if (method === 'agentReview.keep') {
        return new Promise((resolve) => {
          pendingKeep.push((val) => resolve(schema ? schema.parse(val) : val))
        })
      }
      const res =
        method === 'sessions.openMeta'
          ? {
              runtime: 'durable',
              cwd: params?.conversationId === 2 ? '/repo/two' : '/repo/one',
              rootCwd: params?.conversationId === 2 ? '/repo/two' : '/repo/one',
              model: null,
              thinkingLevel: 'off',
              sessionFile: `durable://${String(params?.conversationId ?? 1)}`,
              sessionId: `durable-${String(params?.conversationId ?? 1)}`,
              sessionName: 'S',
            }
          : []
      return Promise.resolve(schema ? schema.parse(res) : res)
    }
  )
  const client: DaemonClient = {
    baseUrl: 'http://127.0.0.1:8788',
    pair: vi.fn(async () => ({ deviceToken: 'tok', deviceName: 'Web' })),
    health: vi.fn(async () => ({ ok: true })),
    capabilities: vi.fn(async () => ({ controlEnabled: true, hasActiveSession: false })),
    rpc: rpc as DaemonClient['rpc'],
    openEventsStream: vi.fn(({ onFrame }) => {
      globalRef.handler = onFrame
      return vi.fn()
    }),
    openGlobalEvents: vi.fn(({ onFrame }) => {
      globalRef.handler = onFrame
      return vi.fn()
    }),
    openConversationEvents: vi.fn(() => vi.fn()),
    openFileSession: vi.fn(async () => 1800),
    closeFileSession: vi.fn(async () => undefined),
    ...STUB_DAEMON_TICKET_METHODS,
  }
  const adapter = createWebOpenPiAdapter({
    client,
    requestWorkspacePick: async () => ({ cancelled: true }),
  })
  return { adapter, globalRef, pendingList, pendingKeep }
}

describe('WebOpenPiAdapter agentReview generation guard', () => {
  it('drops stale list responses after A->B->A switch and preserves live SSE state on keep()', async () => {
    const { adapter, globalRef, pendingList, pendingKeep } = makeRaceHarness()
    const received: number[] = []
    adapter.api.agentReview.onChanged((summary) => received.push(summary.changes.length))
    await adapter.bootstrap()
    for (const id of ['durable://1', 'durable://2', 'durable://1']) {
      await adapter.api.openSession({ path: id })
    }
    const c1 = makeChange('c1')
    const c2 = makeChange('c2')
    globalRef.handler?.({
      event: 'agent_review_changed',
      data: { cwd: '/repo/one', sessionKey: 'durable://1', summary: { changes: [c1] } },
    })
    expect(received).toEqual([1])
    for (const resolve of pendingList) resolve({ changes: [] })
    await Promise.resolve()
    await Promise.resolve()
    expect(received).toEqual([1])

    // SSE-beats-RPC path for keep('c1'): return value must keep [c2], never wipe to [].
    const keepPromise = adapter.api.agentReview.keep('c1')
    globalRef.handler?.({
      event: 'agent_review_changed',
      data: { cwd: '/repo/one', sessionKey: 'durable://1', summary: { changes: [c2] } },
    })
    for (const resolve of pendingKeep) resolve({ changes: [] })
    const kept = await keepPromise
    expect(kept.changes.map((c) => c.id)).toEqual(['c2'])
    // Overlapping keep('c1') vs keep('c2') with no SSE: older resolution must return keep('c2') state.
    const oldKeep = adapter.api.agentReview.keep('c1')
    const oldKeepResolve = pendingKeep.pop()
    const newKeep = adapter.api.agentReview.keep('c2')
    const newKeepResolve = pendingKeep.pop()
    newKeepResolve?.({ changes: [c2] })
    expect((await newKeep).changes.map((c) => c.id)).toEqual(['c2'])
    oldKeepResolve?.({ changes: [c1] })
    expect((await oldKeep).changes.map((c) => c.id)).toEqual(['c2'])

    // Overlapping activeSessionChanged list() vs keep() with no SSE: stale list must not overwrite keep().
    const keepNoSse = adapter.api.agentReview.keep('c1')
    const newestKeep = pendingKeep.pop()
    newestKeep?.({ changes: [] })
    expect((await keepNoSse).changes).toEqual([])
    const emittedAfterKeep: number[] = []
    adapter.api.agentReview.onChanged((s) => emittedAfterKeep.push(s.changes.length))
    await adapter.api.openSession({ path: 'durable://1' })
    const slowList = pendingList.pop()
    const fastKeep = adapter.api.agentReview.keep('c1')
    pendingKeep.pop()?.({ changes: [] })
    await fastKeep
    slowList?.({ changes: [c1] })
    await Promise.resolve()
    await Promise.resolve()
    expect(emittedAfterKeep).toEqual([])
    adapter.dispose()
  })

  it('useAgentReviewChanges ignores stale RPC return when onChanged delivered newer state first', async () => {
    const { adapter, globalRef, pendingList, pendingKeep } = makeRaceHarness()
    const prevOpenPi = window.openpi
    window.openpi = adapter.api
    let hookRef: ReturnType<typeof useAgentReviewChanges> | undefined
    const rendered = render(() => {
      hookRef = useAgentReviewChanges()
      return <div />
    })
    try {
      await adapter.bootstrap()
      await adapter.api.openSession({ path: 'durable://1' })
      flush()
      const c2 = makeChange('c2')
      const keepPromise = hookRef?.keep('c1')
      globalRef.handler?.({
        event: 'agent_review_changed',
        data: { cwd: '/repo/one', sessionKey: 'durable://1', summary: { changes: [c2] } },
      })
      flush()
      for (const resolve of pendingList) resolve({ changes: [] })
      for (const resolve of pendingKeep) resolve({ changes: [] })
      await keepPromise
      flush()
      expect(hookRef?.changes.map((c) => c.id)).toEqual(['c2'])
    } finally {
      rendered.unmount()
      adapter.dispose()
      window.openpi = prevOpenPi
    }
  })
})
