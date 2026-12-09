import { UnsafePathError } from '@earendil-works/chord/delta'
import type { ConversationView, EntryId, TaskGraph, TaskId } from '@earendil-works/pi-durable'
import { describe, expect, it, vi } from 'vitest'
import { wrapSummary } from '../electron/pi/durable/text'
import {
  createConversationDeltaBroadcaster,
  projectConversationView,
  type ConversationViewMeta,
} from '../electron/pi/durable/viewProjector'
import { createConversationViewClient } from '../src/lib/conversationViewClient'
import type { ConversationViewPatch } from '../src/lib/ipc/conversationView'

const BASE_META: ConversationViewMeta = {
  sessionId: 'sess-durable-1',
  sessionName: 'Stage 3 Test',
  cwd: '/workspace/demo',
  model: { provider: 'anthropic', modelId: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
  thinkingLevel: 'medium',
}

function makeView(overrides: Partial<ConversationView> = {}): ConversationView {
  return {
    conversation: { id: 1 as unknown as ConversationView['conversation']['id'] },
    entries: [],
    docs: {},
    ...overrides,
  }
}

describe('viewProjector + chord/delta round-trip (Stage 3.2)', () => {
  it('projects entries, unwrapped compaction, live tools/nestedTools, queue, and depth-2 subagents', () => {
    const convId = 1 as unknown as ConversationView['conversation']['id']
    const convView = makeView({
      before: 9 as unknown as EntryId,
      entries: [
        {
          id: 10 as unknown as EntryId,
          conversationId: convId,
          kind: 'pi.user',
          model: [{ role: 'user', content: 'Refactor auth', timestamp: 1000 }],
        },
        {
          id: 11 as unknown as EntryId,
          conversationId: convId,
          kind: 'pi.assistant',
          model: [
            {
              role: 'assistant',
              api: 'anthropic-messages',
              content: [{ type: 'text', text: 'Checking files...' }],
              model: 'claude-sonnet-4',
              provider: 'anthropic',
              stopReason: 'toolUse',
              usage: {
                input: 100,
                output: 20,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 120,
                cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 },
              },
              timestamp: 1100,
            },
          ],
        },
        {
          id: 12 as unknown as EntryId,
          conversationId: convId,
          kind: 'pi.tool-result',
          model: [
            {
              role: 'toolResult',
              toolCallId: 'tc-1',
              toolName: 'read',
              content: [{ type: 'text', text: 'file contents' }],
              isError: false,
              timestamp: 1200,
            },
          ],
        },
        {
          id: 13 as unknown as EntryId,
          conversationId: convId,
          kind: 'pi.compaction',
          model: [
            {
              role: 'user',
              content: [{ type: 'text', text: wrapSummary('Earlier work') }],
              timestamp: 1250,
            },
          ],
        },
        {
          id: 14 as unknown as EntryId,
          conversationId: convId,
          kind: 'openpi.bash',
          data: { command: 'echo hi', output: 'hi\n', exitCode: 0, timestamp: 1300 },
        },
      ],
      docs: {
        'pi.live': {
          run: { taskId: 50, inputs: [1], turns: 1 },
          generation: {
            attempt: 1,
            message: { role: 'assistant', content: [{ type: 'text', text: 'Streaming...' }] },
          },
          tools: [
            { callId: 'tc-2', name: 'codemode', status: 'running', taskId: 51, output: 'sandbox' },
          ],
          nestedTools: [
            {
              callId: 'tc-2/1',
              parentCallId: 'tc-2',
              parentTaskId: 51,
              taskId: 52,
              name: 'read',
              status: 'done',
              arguments: { path: 'src/index.ts' },
              summary: { isError: false, durationMs: 12 },
            },
          ],
        },
        'pi.inbox': {
          items: [
            { id: 70, mode: 'steer', content: 'Focus on tests' },
            {
              id: 71,
              mode: 'followUp',
              content: [{ type: 'image', data: 'x', mimeType: 'image/png' }],
            },
          ],
        },
      },
    })

    const taskGraph: TaskGraph = {
      tasks: {
        '60': {
          id: 60 as unknown as TaskId,
          kind: 'openpi.subagent.anchor',
          conversationId: convId,
          background: true,
          abortRequested: false,
          state: { status: 'sleeping', phase: 'watching' },
          conversations: [2 as unknown as ConversationView['conversation']['id']],
        },
        '61': {
          id: 61 as unknown as TaskId,
          kind: 'openpi.subagent.worker',
          conversationId: 2 as unknown as ConversationView['conversation']['id'],
          owner: 60 as unknown as TaskId,
          background: false,
          abortRequested: false,
          state: { status: 'running', phase: 'depth-2' },
          conversations: [],
        },
        '99': {
          id: 99 as unknown as TaskId,
          kind: 'openpi.subagent.anchor',
          conversationId: 999 as unknown as ConversationView['conversation']['id'],
          background: false,
          abortRequested: false,
          state: { status: 'running', phase: 'unrelated' },
          conversations: [],
        },
      },
    }

    const view = projectConversationView({ conversationView: convView, taskGraph, meta: BASE_META })
    expect(view.status).toBe('running')
    expect(view.hasMoreBefore).toBe(true)
    expect(view.beforeEntryId).toBe(9)
    expect(view.entries.map((e) => e.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'compaction',
      'bash',
    ])
    expect(view.entries[3]?.compactionSummary).toBe('Earlier work')
    expect(view.queue).toEqual({ steering: ['Focus on tests'], followUp: ['(queued message)'] })
    expect(view.subagents.map((s) => s.taskId)).toEqual([60, 61])
  })

  it('round-trips JSON-serialized chord/delta patches across initial and late subscribers', () => {
    const v0 = projectConversationView({ conversationView: makeView(), meta: BASE_META })
    const broadcaster = createConversationDeltaBroadcaster(v0, { flushMs: 0 })
    const wire = (p: ConversationViewPatch) => JSON.parse(JSON.stringify(p))

    const clientA = createConversationViewClient()
    const patchesA: ConversationViewPatch[] = []
    broadcaster.subscribe((p) => {
      patchesA.push(p)
      clientA.apply(wire(p))
    })
    expect(patchesA[0]?.isBase).toBe(true)
    expect(clientA.current).toEqual(v0)

    const liveMsg = (text: string) =>
      projectConversationView({
        conversationView: makeView({
          docs: {
            'pi.live': {
              run: { taskId: 1, inputs: [], turns: 0 },
              generation: {
                attempt: 1,
                message: { role: 'assistant', content: [{ type: 'text', text }] },
              },
            },
          },
        }),
        meta: BASE_META,
      })

    const v1 = liveMsg('Hello')
    broadcaster.update(v1)
    expect(patchesA[1]?.isBase).toBe(false)
    expect(clientA.current).toEqual(v1)

    const clientB = createConversationViewClient()
    broadcaster.subscribe((p) => {
      clientB.apply(wire(p))
    })
    expect(clientB.current).toEqual(v1)

    const v2 = projectConversationView({
      conversationView: makeView({
        docs: { 'pi.live': { runFailure: { reason: 'model_error', detail: 'rate limited' } } },
      }),
      meta: BASE_META,
    })
    broadcaster.update(v2)
    expect(clientA.current).toEqual(v2)
    expect(clientB.current).toEqual(v2)
    expect(clientA.current?.status).toBe('error')
    broadcaster.close()
  })

  it('coalesces rapid updates and enforces seq-gap, switch-base, and prototype-pollution guards', () => {
    vi.useFakeTimers()
    try {
      const v0 = projectConversationView({ conversationView: makeView(), meta: BASE_META })
      const broadcaster = createConversationDeltaBroadcaster(v0, { flushMs: 20 })
      const received: ConversationViewPatch[] = []
      const client = createConversationViewClient()
      broadcaster.subscribe((p) => {
        received.push(p)
        client.apply(p)
      })
      for (const text of ['a', 'ab', 'abc']) {
        broadcaster.update(
          projectConversationView({
            conversationView: makeView({
              docs: {
                'pi.live': {
                  run: { taskId: 1, inputs: [], turns: 0 },
                  generation: {
                    attempt: 1,
                    message: { role: 'assistant', content: [{ type: 'text', text }] },
                  },
                },
              },
            }),
            meta: BASE_META,
          })
        )
      }
      expect(received).toHaveLength(1)
      vi.advanceTimersByTime(25)
      expect(received).toHaveLength(2)

      // Wrong-conversation incremental patch must throw WITHOUT clobbering active decoder/state.
      expect(() =>
        client.apply({
          conversationId: 99,
          seq: 1,
          isBase: false,
          ops: [['s', ['status'], 'idle']],
        })
      ).toThrow(/while viewing 1/)
      expect(client.current?.conversationId).toBe(1)

      // Sequence gap must throw and reset client until a fresh base arrives.
      expect(() =>
        client.apply({ conversationId: 1, seq: 5, isBase: false, ops: [['s', ['status'], 'idle']] })
      ).toThrow(/sequence gap/)
      expect(client.current).toBeNull()

      // Prototype-polluting wire op rejected cleanly.
      client.apply({ conversationId: 1, seq: 0, isBase: true, ops: [['r', v0]] })
      expect(() =>
        client.apply({
          conversationId: 1,
          seq: 1,
          isBase: false,
          ops: [['s', ['__proto__', 'polluted'], true]],
        })
      ).toThrow(UnsafePathError)
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
      broadcaster.close()
    } finally {
      vi.useRealTimers()
    }
  })
})
