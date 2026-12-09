import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { UnsafePathError } from '@earendil-works/chord/delta'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'
import {
  createConversationDeltaBroadcaster,
  projectConversationView,
  type ConversationViewMeta,
} from '../electron/pi/durable/viewProjector'
import { createConversationViewClient } from '../src/lib/conversationViewClient'

/**
 * Integration oracle test: drives a real `@earendil-works/pi-durable` `Harness` over `MemoryStorage`
 * and verifies `projectConversationView` + `@earendil-works/chord/delta` wire round-trip against
 * real `Conversation.watch()` and `Harness.watchTaskGraph()` snapshots.
 */

describe('viewProjector real Harness oracle (Stage 3.2)', () => {
  it('projects real ConversationView + TaskGraph ticks through JSON wire deltas', async () => {
    const faux = fauxProvider()
    faux.setResponses([fauxAssistantMessage(fauxText('Durable answer from real Harness'))])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = models.getModels()[0]
    expect(model).toBeDefined()
    if (!model) return

    const storage = new MemoryStorage()
    const harness = await Harness.open(
      storage,
      { models, registry: createRegistry() },
      BACKGROUND_CONTEXT
    )

    try {
      const conv = await harness.root(BACKGROUND_CONTEXT, {
        agent: { model: { provider: model.provider, modelId: model.id } },
      })
      const meta: ConversationViewMeta = {
        sessionId: `durable-${conv.id}`,
        sessionName: 'Real Harness Test',
        cwd: '/tmp/ws',
        model: { provider: model.provider, modelId: model.id, name: model.name },
        thinkingLevel: 'off',
      }

      const viewHandle = await conv.watch(BACKGROUND_CONTEXT)
      const graphHandle = await harness.watchTaskGraph(BACKGROUND_CONTEXT)

      let latestConvView = viewHandle.value
      let latestGraph = graphHandle.value
      const initial = projectConversationView({
        conversationView: latestConvView,
        taskGraph: latestGraph,
        meta,
      })

      const broadcaster = createConversationDeltaBroadcaster(initial, { flushMs: 0 })
      const client = createConversationViewClient()
      let patchCount = 0
      broadcaster.subscribe((patch) => {
        patchCount += 1
        // Simulate JSON serialization across Electron IPC / PWA SSE boundary.
        const wire = JSON.parse(JSON.stringify(patch))
        client.apply(wire)
      })

      viewHandle.start(async (call) => {
        if (call.kind === 'value') {
          latestConvView = call.value
          broadcaster.update(
            projectConversationView({
              conversationView: latestConvView,
              taskGraph: latestGraph,
              meta,
            })
          )
        }
      })
      graphHandle.start(async (call) => {
        if (call.kind === 'value') {
          latestGraph = call.value
          broadcaster.update(
            projectConversationView({
              conversationView: latestConvView,
              taskGraph: latestGraph,
              meta,
            })
          )
        }
      })

      const submission = await conv.submit(
        { type: 'input', content: 'Say hello from real durable harness' },
        BACKGROUND_CONTEXT
      )
      const settled = await submission.wait(BACKGROUND_CONTEXT)
      expect(settled.status).toBe('done')

      await viewHandle.stop()
      await graphHandle.stop()
      broadcaster.flush()

      const finalView = client.current
      expect(patchCount).toBeGreaterThanOrEqual(2)
      expect(finalView?.status).toBe('idle')
      expect(finalView?.entries.some((e) => e.role === 'user')).toBe(true)
      expect(finalView?.entries.some((e) => e.role === 'assistant')).toBe(true)
      expect(JSON.stringify(finalView?.entries)).toContain('Durable answer from real Harness')

      broadcaster.close()
    } finally {
      await harness.close(BACKGROUND_CONTEXT)
    }
  })

  it('enforces seq-gap, switch-base, Zod incremental validation, and prototype-pollution guards', () => {
    const baseView = {
      conversationId: 1,
      sessionId: 's1',
      sessionName: null,
      cwd: '/tmp/ws',
      status: 'idle' as const,
      model: null,
      thinkingLevel: null,
      entries: [],
      hasMoreBefore: false,
      beforeEntryId: null,
      live: { tools: [], nestedTools: [], compactions: [] },
      queue: { steering: [], followUp: [] },
      subagents: [],
    }
    const client = createConversationViewClient()
    client.apply({ conversationId: 1, seq: 0, isBase: true, ops: [['r', baseView]] })

    // Wrong-conversation incremental patch must throw without clobbering active state.
    expect(() =>
      client.apply({ conversationId: 99, seq: 1, isBase: false, ops: [['s', ['status'], 'idle']] })
    ).toThrow(/while viewing 1/)
    expect(client.current?.conversationId).toBe(1)

    // Incremental patch that violates OpenPiConversationView schema must throw and reset.
    expect(() =>
      client.apply({
        conversationId: 1,
        seq: 1,
        isBase: false,
        ops: [['s', ['entries'], 'not-an-array']],
      })
    ).toThrow()
    expect(client.current).toBeNull()

    // Sequence gap must throw and reset client until a fresh base arrives.
    client.apply({ conversationId: 1, seq: 0, isBase: true, ops: [['r', baseView]] })
    expect(() =>
      client.apply({ conversationId: 1, seq: 5, isBase: false, ops: [['s', ['status'], 'idle']] })
    ).toThrow(/sequence gap/)
    expect(client.current).toBeNull()

    // Prototype-polluting wire op rejected cleanly.
    client.apply({ conversationId: 1, seq: 0, isBase: true, ops: [['r', baseView]] })
    expect(() =>
      client.apply({
        conversationId: 1,
        seq: 1,
        isBase: false,
        ops: [['s', ['__proto__', 'polluted'], true]],
      })
    ).toThrow(UnsafePathError)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})
