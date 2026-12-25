import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createConversationDeltaBroadcaster } from '../server/pi/durable/viewProjector'
import { GateRegistry } from '../server/remote/gates'
import { SseHub } from '../server/remote/sse'
import { SseParser } from '../src/lib/daemon/sseStream'
import { createConversationViewClient } from '../src/lib/conversationViewClient'
import {
  conversationViewPatchSchema,
  type ConversationViewPatch,
  type OpenPiConversationView,
} from '../src/lib/ipc/conversationView'

function makeView(
  id: number,
  overrides: Partial<OpenPiConversationView> = {}
): OpenPiConversationView {
  return {
    conversationId: id,
    sessionId: `durable-${id}`,
    sessionName: `Session ${id}`,
    cwd: '/tmp/workspace',
    status: 'idle',
    model: null,
    thinkingLevel: 'medium',
    entries: [],
    hasMoreBefore: false,
    beforeEntryId: null,
    live: { tools: [], nestedTools: [], compactions: [] },
    queue: { steering: [], followUp: [] },
    subagents: [],
    ...overrides,
  }
}

function createFakeResponse() {
  const emitter = new EventEmitter()
  const chunks: string[] = []
  let destroyed = false
  const response = Object.assign(emitter, {
    writableLength: 0,
    write(chunk: string) {
      chunks.push(chunk)
      return true
    },
    destroy() {
      destroyed = true
      emitter.emit('close')
    },
  })
  return {
    response: response as unknown as ServerResponse,
    chunks,
    isDestroyed: () => destroyed,
    emitClose: () => emitter.emit('close'),
  }
}

function parseViewPatches(chunks: string[]): ConversationViewPatch[] {
  const parser = new SseParser()
  const frames = parser.push(chunks.join(''))
  const patches: ConversationViewPatch[] = []
  for (const frame of frames) {
    if (frame.event === 'view_patch') {
      patches.push(conversationViewPatchSchema.parse(frame.data))
    }
  }
  return patches
}

describe('SseHub view_patch streaming', () => {
  it('streams immediate isBase view_patch on attach and incremental chord/delta updates', async () => {
    const initial = makeView(1)
    const broadcaster = createConversationDeltaBroadcaster(initial, { flushMs: 0 })
    const unsubSpy = vi.fn(async () => {})

    const hub = new SseHub(new GateRegistry(), Date.now, undefined, async (listener) => {
      const stop = broadcaster.subscribe(listener)
      return async () => {
        stop()
        await unsubSpy()
      }
    })

    const fake = createFakeResponse()
    hub.attachMultiplexed(fake.response, 10, { conversationId: null })
    await Promise.resolve()

    const updated = makeView(1, {
      status: 'running',
      entries: [
        {
          id: 1,
          kind: 'user',
          role: 'user',
          timestamp: 100,
          content: [{ type: 'text', text: 'hello' }],
        },
      ],
    })
    broadcaster.update(updated)

    const patches = parseViewPatches(fake.chunks)
    expect(patches).toHaveLength(2)
    expect(patches[0].isBase).toBe(true)
    expect(patches[1].isBase).toBe(false)

    const client = createConversationViewClient()
    expect(client.apply(patches[0])).toEqual(initial)
    expect(client.apply(patches[1])).toEqual(updated)

    hub.stop()
    await Promise.resolve()
    expect(unsubSpy).toHaveBeenCalledTimes(1)
    broadcaster.close()
  })

  it('refreshViewSubscriptions tears down previous view subscription and sends fresh base frame', async () => {
    let activeBroadcaster = createConversationDeltaBroadcaster(makeView(1), { flushMs: 0 })
    const stops: Array<ReturnType<typeof vi.fn>> = []

    const hub = new SseHub(new GateRegistry(), Date.now, undefined, async (listener) => {
      const stop = activeBroadcaster.subscribe(listener)
      const spy = vi.fn(async () => {
        stop()
      })
      stops.push(spy)
      return spy
    })

    const fake = createFakeResponse()
    hub.attachMultiplexed(fake.response, 1, { conversationId: null })
    await Promise.resolve()
    expect(stops).toHaveLength(1)

    const nextBroadcaster = createConversationDeltaBroadcaster(makeView(2), { flushMs: 0 })
    activeBroadcaster = nextBroadcaster
    hub.refreshViewSubscriptions()
    await Promise.resolve()

    expect(stops[0]).toHaveBeenCalledTimes(1)
    expect(stops).toHaveLength(2)

    const patches = parseViewPatches(fake.chunks)
    expect(patches).toHaveLength(2)
    expect(patches[0].conversationId).toBe(1)
    expect(patches[0].isBase).toBe(true)
    expect(patches[1].conversationId).toBe(2)
    expect(patches[1].isBase).toBe(true)

    hub.dropDevice(1)
    await Promise.resolve()
    expect(stops[1]).toHaveBeenCalledTimes(1)
    nextBroadcaster.close()
  })

  it('cleans up late-resolving subscribeView if client disconnects before attach resolves', async () => {
    const deferred: { resolve: ((stop: () => Promise<void>) => void) | null } = { resolve: null }
    const stopSpy = vi.fn(async () => {})

    const hub = new SseHub(new GateRegistry(), Date.now, undefined, () => {
      return new Promise((resolve) => {
        deferred.resolve = resolve
      })
    })

    const fake = createFakeResponse()
    hub.attachMultiplexed(fake.response, 7, { conversationId: null })
    fake.emitClose()

    deferred.resolve?.(stopSpy)
    await Promise.resolve()
    await Promise.resolve()

    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(hub.clientCount()).toBe(0)
  })

  it('emits view_reset when active durable view detaches (e.g. switch to SDK)', async () => {
    let activeBroadcaster: ReturnType<typeof createConversationDeltaBroadcaster> | null =
      createConversationDeltaBroadcaster(makeView(1), { flushMs: 0 })

    const hub = new SseHub(new GateRegistry(), Date.now, undefined, async (listener) => {
      if (!activeBroadcaster) return null
      const stop = activeBroadcaster.subscribe(listener)
      return async () => stop()
    })

    const fake = createFakeResponse()
    hub.attachMultiplexed(fake.response, 3, { conversationId: null })
    await Promise.resolve()

    activeBroadcaster.close()
    activeBroadcaster = null
    hub.refreshViewSubscriptions()
    await Promise.resolve()

    const frames = new SseParser().push(fake.chunks.join(''))
    expect(frames.some((f) => f.event === 'view_patch')).toBe(true)
    expect(frames.some((f) => f.event === 'view_reset')).toBe(true)
    hub.stop()
  })

  it('delivers large >512 KiB base view_patch frames on an idle socket without disconnecting', async () => {
    const bigText = 'x'.repeat(600 * 1024)
    const largeView = makeView(1, {
      entries: [
        {
          id: 1,
          kind: 'user',
          role: 'user',
          timestamp: 100,
          content: [{ type: 'text', text: bigText }],
        },
      ],
    })
    const broadcaster = createConversationDeltaBroadcaster(largeView, { flushMs: 0 })
    const hub = new SseHub(new GateRegistry(), Date.now, undefined, async (listener) => {
      const stop = broadcaster.subscribe(listener)
      return async () => stop()
    })

    const fake = createFakeResponse()
    hub.attachMultiplexed(fake.response, 9, { conversationId: null })
    await Promise.resolve()

    expect(fake.isDestroyed()).toBe(false)
    const patches = parseViewPatches(fake.chunks)
    expect(patches).toHaveLength(1)
    expect(patches[0].isBase).toBe(true)
    expect(createConversationViewClient().apply(patches[0])).toEqual(largeView)

    hub.stop()
    broadcaster.close()
  })
})
