import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import { resetRuntimeCapabilities } from '../src/lib/daemon/runtimeCapabilities'
import type { SseFrame } from '../src/lib/daemon/sseStream'
import { createWebOpenPiAdapter } from '../src/lib/daemon/webOpenPiAdapter'

afterEach(() => {
  resetRuntimeCapabilities()
  vi.restoreAllMocks()
})

describe('WebOpenPiAdapter agentReview generation guard', () => {
  it('drops stale agentReview.list responses after A->B->A switch and live SSE update', async () => {
    const globalRef: { handler: ((frame: SseFrame) => void) | null } = { handler: null }
    const pendingList: Array<(value: unknown) => void> = []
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
      openGlobalEvents: vi.fn(({ onFrame }) => {
        globalRef.handler = onFrame
        return vi.fn()
      }),
      openConversationEvents: vi.fn(() => vi.fn()),
      openFileSession: vi.fn(async () => 1800),
      closeFileSession: vi.fn(async () => undefined),
    }
    const adapter = createWebOpenPiAdapter({
      client,
      requestWorkspacePick: async () => ({ cancelled: true }),
    })
    const received: number[] = []
    adapter.api.agentReview.onChanged((summary) => received.push(summary.changes.length))
    await adapter.bootstrap()
    for (const id of ['durable://1', 'durable://2', 'durable://1']) {
      await adapter.api.openSession({ path: id })
    }
    const sampleChange = {
      id: 'c1',
      path: 'a.ts',
      toolCallId: 't1',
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
    }
    globalRef.handler?.({
      event: 'agent_review_changed',
      data: { cwd: '/repo/one', sessionKey: 'durable://1', summary: { changes: [sampleChange] } },
    })
    expect(received).toEqual([1])
    for (const resolve of pendingList) resolve({ changes: [] })
    await Promise.resolve()
    await Promise.resolve()
    expect(received).toEqual([1])
    adapter.dispose()
  })
})
