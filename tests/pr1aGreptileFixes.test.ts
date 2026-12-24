import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { defineRpcMethod } from '../daemon/rpc/types'
import { sendAttachReplay } from '../server/remote/sseFrames'
import { SseRingBuffer } from '../server/remote/sseRingBuffer'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import type { DaemonClient } from '../src/lib/daemon/daemonClient'
import type { SseFrame } from '../src/lib/daemon/sseStream'
import { createWebTabState } from '../src/lib/daemon/webOpenPiState'
import { STUB_DAEMON_TICKET_METHODS } from './daemonClientStub'

describe('PR 1a Greptile P1/P2 fixes', () => {
  it('keeps main stream alive when inspector opens secondary conversation and promotes on close', () => {
    const primaryCalls: Array<{
      conv: number | null | undefined
      stop: ReturnType<typeof vi.fn>
      onFrame: (f: SseFrame) => void
    }> = []
    const secondaryCalls: Array<{
      conv: number
      stop: ReturnType<typeof vi.fn>
      onFrame: (f: SseFrame) => void
    }> = []
    const client: DaemonClient = {
      baseUrl: 'http://127.0.0.1:8788',
      pair: vi.fn(),
      health: vi.fn(),
      capabilities: vi.fn(),
      rpc: vi.fn() as DaemonClient['rpc'],
      openEventsStream: vi.fn(({ conversationId, onFrame }) => {
        const stop = vi.fn()
        primaryCalls.push({ conv: conversationId, stop, onFrame })
        return stop
      }),
      openConversationEvents: vi.fn((conv, { onFrame }) => {
        const stop = vi.fn()
        secondaryCalls.push({ conv, stop, onFrame })
        return stop
      }),
      openGlobalEvents: vi.fn(() => vi.fn()),
      openFileSession: vi.fn(async () => 1800),
      closeFileSession: vi.fn(async () => undefined),
      ...STUB_DAEMON_TICKET_METHODS,
    }
    const state = createWebTabState(client)

    state.openConversationStream(101)
    expect(primaryCalls).toHaveLength(1)
    expect(primaryCalls[0]?.conv).toBe(101)

    // startEventsStream stays idempotent while primary stream is open.
    state.startEventsStream()
    expect(primaryCalls).toHaveLength(1)

    // Opening inspector conversation 202 keeps 101 live on primary and opens secondary 202.
    state.openConversationStream(202)
    expect(primaryCalls[0]?.stop).not.toHaveBeenCalled()
    expect(secondaryCalls).toHaveLength(1)
    expect(secondaryCalls[0]?.conv).toBe(202)

    // Closing inspector stops secondary 202 and leaves primary 101 untouched.
    state.closeConversationStream(202)
    expect(secondaryCalls[0]?.stop).toHaveBeenCalledTimes(1)
    expect(primaryCalls[0]?.stop).not.toHaveBeenCalled()

    // Explicit openConversationStream(101) refreshes the primary base snapshot.
    state.openConversationStream(101)
    expect(primaryCalls).toHaveLength(2)
    expect(primaryCalls[0]?.stop).toHaveBeenCalledTimes(1)
    expect(primaryCalls[1]?.conv).toBe(101)

    // Closing primary while secondary 303 is open promotes 303 onto primary.
    state.openConversationStream(303)
    expect(secondaryCalls).toHaveLength(2)
    state.closeConversationStream(101)
    expect(secondaryCalls[1]?.stop).toHaveBeenCalledTimes(1)
    expect(primaryCalls.at(-1)?.conv).toBe(303)
    state.dispose()
  })

  it('restores pending gates and device prompts after valid cursor replay', () => {
    const ringBuffer = new SseRingBuffer()
    const first = ringBuffer.record({ type: 'session_index_updated', data: {} })
    ringBuffer.record({ type: 'permissions_changed', data: {} })
    const frames: string[] = []
    const ok = sendAttachReplay({
      ringBuffer,
      deviceId: 7,
      conversationId: null,
      multiplexed: true,
      cursor: first.id,
      gates: [{ id: 'g1' }],
      capabilities: { controlEnabled: true, hasActiveSession: false, browserAvailable: false },
      extra: {
        getPendingExtensionUiRequests: () => [
          {
            id: 'ui-1',
            method: 'confirm',
            title: 'Approve?',
            message: 'ok',
          } satisfies ExtensionUiRequest,
        ],
        getPendingDeviceEvents: () => [
          { type: 'mcp_oauth_event', data: { type: 'auth', serverName: 'docs' } },
        ],
      },
      isAlive: () => true,
      writeFrame: (frame) => frames.push(frame),
    })
    expect(ok).toBe(true)
    const joined = frames.join('')
    expect(joined).toContain('event: permissions_changed')
    expect(joined).toContain('event: gate_update')
    expect(joined).toContain('event: control_update')
    expect(joined).toContain('event: extension_ui_request')
    expect(joined).toContain('event: mcp_oauth_event')
  })

  it('fails closed with 401 when neither resolveDeviceRole nor context.role is provided', async () => {
    const handler = vi.fn(() => ({ ok: true }))
    const rpc = createRpcDispatcher({
      methods: new Map([
        [
          'admin.check',
          defineRpcMethod({
            access: 'admin',
            maxBodyBytes: 1024,
            schema: z.object({}).strict(),
            handler,
          }),
        ],
      ]),
      isControlEnabled: () => true,
    })
    expect(await rpc.dispatch('admin.check', {}, { deviceId: 1 })).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
    expect(handler).not.toHaveBeenCalled()
    expect((await rpc.dispatch('admin.check', {}, { deviceId: 1, role: 'owner' })).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})
