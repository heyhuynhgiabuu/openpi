/**
 * remote/sse — the session-event fan-out tap.
 *
 * One producer, two consumers: main already fans validated AgentSessionEvents
 * out to the desktop renderer (messages.ts); the remote stream subscribes to
 * the same dispatch so the phone sees the same envelopes. Events are filtered
 * to the P0 subset and serialized as Server-Sent Events. The gate registry
 * contributes a synthetic gate_update snapshot whenever a gate opens, settles,
 * or expires; every new stream also gets one immediately on attach so the PWA
 * can render the pending-gate badge without an extra round-trip.
 *
 * Transport notes: SSE is one-way (server → phone), which removes the
 * hand-rolled WS frame parser from the trust boundary entirely. The token
 * stays in the Authorization header — never a query string, so nothing
 * secret lands in logs. The PWA consumes this with fetch-streaming: native
 * EventSource cannot set custom headers.
 */

import type { ServerResponse } from 'node:http'
import type { ConversationViewPatch } from '../../src/lib/ipc/conversationView'
import type { GateRegistry, GateSnapshot } from './gates'
import type { RemoteCapabilities } from './protocol'

export type RemoteViewSubscriber = (
  listener: (patch: ConversationViewPatch) => void
) => Promise<(() => Promise<void>) | null>

export type RemoteConversationViewSubscriber = (
  conversationId: number,
  listener: (patch: ConversationViewPatch) => void
) => Promise<(() => Promise<void>) | null>

/** P0 event subset — mirroring the desktop envelope, nothing more. */
const REMOTE_EVENT_TYPES = new Set<string>([
  'agent_start',
  'agent_end',
  'message_start',
  'message_update',
  'message_end',
  'tool_execution_start',
  'tool_execution_update',
  'tool_execution_end',
  'queue_update',
])

const KEEPALIVE_MS = 15_000
/** A write backlog beyond this marks the consumer as slow; the stream is dropped. */
const MAX_BUFFERED_BYTES = 512 * 1024
/** Hard ceiling for a single frame (e.g. large base ConversationView snapshot) on an idle socket. */
const MAX_SINGLE_FRAME_BYTES = 16 * 1024 * 1024

interface SseClient {
  response: ServerResponse
  deviceId: number
  conversationId: number | null
  viewGeneration: number
  stopView: (() => Promise<void>) | null
}

export class SseHub {
  private clients = new Set<SseClient>()
  private keepalive: NodeJS.Timeout | null = null
  private unsubGate: (() => void) | null = null

  constructor(
    private readonly registry: GateRegistry,
    private readonly now: () => number = Date.now,
    private readonly getCapabilities?: () => RemoteCapabilities,
    private readonly subscribeView?: RemoteViewSubscriber,
    private readonly subscribeConversationView?: RemoteConversationViewSubscriber
  ) {}

  /** Wires gate registry changes into the stream; call once at server start. */
  start(): void {
    this.unsubGate = this.registry.onChange(() => {
      this.broadcast('gate_update', { gates: this.registry.pendingWithTokens(this.now()) })
    })
  }

  stop(): void {
    this.unsubGate?.()
    this.unsubGate = null
    if (this.keepalive) clearInterval(this.keepalive)
    this.keepalive = null
    for (const client of [...this.clients]) this.detach(client)
  }

  /**
   * Adopts an already-authenticated response as an SSE stream. server.ts has
   * settled the 200 + text/event-stream head before calling; from here the
   * stream is write-only — no request data is ever read again. The stream
   * opens with one gate snapshot so a reconnecting client is current at once.
   */
  attach(response: ServerResponse, deviceId: number): void {
    this.attachClient(response, deviceId, null)
  }

  /** Attaches an authenticated client pinned strictly to one conversationId. */
  attachConversation(response: ServerResponse, deviceId: number, conversationId: number): void {
    this.attachClient(response, deviceId, conversationId)
  }

  private attachClient(
    response: ServerResponse,
    deviceId: number,
    conversationId: number | null
  ): void {
    const client: SseClient = {
      response,
      deviceId,
      conversationId,
      viewGeneration: 0,
      stopView: null,
    }
    response.write('retry: 3000\n\n')
    this.clients.add(client)
    response.on('close', () => {
      this.cleanupClient(client)
    })
    this.writeFrame(
      client,
      formatFrame('gate_update', { gates: this.registry.pendingWithTokens(this.now()) })
    )
    if (this.getCapabilities) {
      this.writeFrame(client, formatFrame('control_update', this.getCapabilities()))
    }
    this.attachView(client)
    if (this.clients.size === 1 && !this.keepalive) {
      this.keepalive = setInterval(() => this.keepaliveTick(), KEEPALIVE_MS)
      this.keepalive.unref()
    }
  }

  /** Re-subscribes global clients when the desktop switches active conversation. */
  refreshViewSubscriptions(): void {
    for (const client of [...this.clients]) {
      if (client.conversationId === null) this.attachView(client)
    }
  }

  /** Closes every stream belonging to a device — revocation is immediate. */
  dropDevice(deviceId: number): void {
    for (const client of [...this.clients]) {
      if (client.deviceId === deviceId) this.detach(client)
    }
  }

  /** Fan-out hook called by main for global (non-pinned) session event streams only. */
  onSessionEvent(event: { type?: string }): void {
    const type = event.type ?? ''
    if (!REMOTE_EVENT_TYPES.has(type)) return
    const frame = formatFrame(type, event)
    for (const client of [...this.clients]) {
      if (client.conversationId === null) this.writeFrame(client, frame)
    }
  }

  /** Broadcasts updated remote control capabilities to every connected SSE client. */
  broadcastControl(capabilities: RemoteCapabilities): void {
    this.broadcast('control_update', capabilities)
  }

  clientCount(): number {
    return this.clients.size
  }

  private broadcast(type: string, data: unknown): void {
    const frame = formatFrame(type, data)
    for (const client of [...this.clients]) {
      this.writeFrame(client, frame)
    }
  }

  /** Node owns the queue; bound backlog for slow consumers while permitting large single base snapshots on idle sockets. */
  private writeFrame(client: SseClient, frame: string): void {
    const frameBytes = Buffer.byteLength(frame)
    const queuedBytes = client.response.writableLength
    const exceedsBacklog = queuedBytes > 0 && queuedBytes + frameBytes > MAX_BUFFERED_BYTES
    if (frameBytes > MAX_SINGLE_FRAME_BYTES || exceedsBacklog) {
      this.detach(client)
      return
    }
    try {
      client.response.write(frame)
    } catch {
      this.detach(client)
    }
  }

  private keepaliveTick(): void {
    for (const client of [...this.clients]) {
      this.writeFrame(client, ': keepalive\n\n')
    }
  }

  private attachView(client: SseClient): void {
    const gen = ++client.viewGeneration
    const prevStop = client.stopView
    client.stopView = null
    if (prevStop) void prevStop().catch(() => undefined)
    const listener = (patch: ConversationViewPatch) => {
      if (this.clients.has(client) && client.viewGeneration === gen) {
        this.writeFrame(client, formatFrame('view_patch', patch))
      }
    }
    const targetId = client.conversationId
    const subConv = this.subscribeConversationView
    const subView = this.subscribeView
    const subscribe =
      targetId !== null
        ? subConv
          ? () => subConv(targetId, listener)
          : null
        : subView
          ? () => subView(listener)
          : null
    if (!subscribe) {
      if (this.clients.has(client)) this.writeFrame(client, formatFrame('view_reset', {}))
      return
    }
    void subscribe()
      .then((stop) => {
        if (!stop) {
          if (this.clients.has(client) && client.viewGeneration === gen) {
            this.writeFrame(client, formatFrame('view_reset', {}))
          }
          return
        }
        if (!this.clients.has(client) || client.viewGeneration !== gen) {
          void stop().catch(() => undefined)
          return
        }
        client.stopView = stop
      })
      .catch(() => undefined)
  }

  private cleanupClient(client: SseClient): void {
    this.clients.delete(client)
    client.viewGeneration += 1
    const stop = client.stopView
    client.stopView = null
    if (stop) void stop().catch(() => undefined)
  }

  private detach(client: SseClient): void {
    this.cleanupClient(client)
    try {
      client.response.destroy()
    } catch {
      // Already destroyed.
    }
  }
}

function formatFrame(type: string, data: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
}

export type { GateSnapshot }
