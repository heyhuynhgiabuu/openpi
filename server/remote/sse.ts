/**
 * remote/sse — one-way SSE session-event fan-out (server -> client).
 * Bearer stays in Authorization header (fetch-streaming; EventSource cannot set headers).
 * Emits an initial gate_update snapshot on attach for pending-gate badges.
 */

import type { ServerResponse } from 'node:http'
import type { ExtensionUiRequest } from '../../src/lib/extensionUiTypes'
import type { ConversationViewPatch } from '../../src/lib/ipc/conversationView'
import type { GateRegistry, GateSnapshot } from './gates'
import type { RemoteCapabilities } from './protocol'
import {
  formatSseFrame,
  REMOTE_EVENT_TYPES,
  sendAttachReplay,
  startClientStreams,
  type RemoteConversationEventSubscriber,
  type SseHubExtraOptions,
} from './sseFrames'
import { SseRingBuffer } from './sseRingBuffer'

export type { RemoteConversationEventSubscriber, SseHubExtraOptions }

export type RemoteViewSubscriber = (
  listener: (patch: ConversationViewPatch) => void
) => Promise<(() => Promise<void>) | null>

export type RemoteConversationViewSubscriber = (
  conversationId: number,
  listener: (patch: ConversationViewPatch) => void
) => Promise<(() => Promise<void>) | null>

const KEEPALIVE_MS = 15_000
/** A write backlog beyond this marks the consumer as slow; the stream is dropped. */
const MAX_BUFFERED_BYTES = 512 * 1024
/** Hard ceiling for a single frame (e.g. large base ConversationView snapshot) on an idle socket. */
const MAX_SINGLE_FRAME_BYTES = 16 * 1024 * 1024

interface SseClient {
  response: ServerResponse
  deviceId: number
  conversationId: number | null
  multiplexed: boolean
  viewGeneration: number
  stopView: (() => Promise<void>) | null
  stopEvents: (() => Promise<void>) | null
}

export class SseHub {
  private clients = new Set<SseClient>()
  private keepalive: NodeJS.Timeout | null = null
  private unsubGate: (() => void) | null = null
  private readonly ringBuffer = new SseRingBuffer()

  constructor(
    private readonly registry: GateRegistry,
    private readonly now: () => number = Date.now,
    private readonly getCapabilities?: () => RemoteCapabilities,
    private readonly subscribeView?: RemoteViewSubscriber,
    private readonly subscribeConversationView?: RemoteConversationViewSubscriber,
    private readonly extra?: SseHubExtraOptions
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

  /** Adopts an authenticated response as an SSE stream and sends an initial gate snapshot. */
  attach(response: ServerResponse, deviceId: number): void {
    this.attachClient(response, deviceId, null, false, null)
  }

  /** Attaches an authenticated client pinned strictly to one conversationId. */
  attachConversation(response: ServerResponse, deviceId: number, conversationId: number): void {
    this.attachClient(response, deviceId, conversationId, false, null)
  }

  /** Attaches a multiplexed `/api/v1/events` client with optional `cursor` replay and `conv` stream. */
  attachMultiplexed(
    response: ServerResponse,
    deviceId: number,
    options: { readonly conversationId: number | null; readonly cursor?: string | null }
  ): void {
    this.attachClient(response, deviceId, options.conversationId, true, options.cursor ?? null)
  }

  private attachClient(
    response: ServerResponse,
    deviceId: number,
    conversationId: number | null,
    multiplexed: boolean,
    cursor: string | null
  ): void {
    const client: SseClient = {
      response,
      deviceId,
      conversationId,
      multiplexed,
      viewGeneration: 0,
      stopView: null,
      stopEvents: null,
    }
    this.clients.add(client)
    response.on('close', () => this.cleanupClient(client))
    try {
      response.write('retry: 3000\n\n')
    } catch {
      this.detach(client)
      return
    }
    const ok = sendAttachReplay({
      ringBuffer: this.ringBuffer,
      deviceId,
      conversationId,
      multiplexed,
      cursor,
      gates: this.registry.pendingWithTokens(this.now()),
      capabilities: this.getCapabilities?.(),
      extra: this.extra,
      isAlive: () => this.clients.has(client),
      writeFrame: (frame) => this.writeFrame(client, frame),
    })
    if (!ok) return
    this.attachView(client)
    if (this.clients.size > 0 && !this.keepalive) {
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

  /** Removes buffered device-targeted events (e.g. OAuth prompts) on downgrade or revoke. */
  purgeDeviceEvents(deviceId: number): void {
    this.ringBuffer.purgeTargetDevice(deviceId)
  }

  /** Closes every stream belonging to a device — revocation is immediate. */
  dropDevice(deviceId: number): void {
    this.ringBuffer.purgeTargetDevice(deviceId)
    for (const client of [...this.clients]) if (client.deviceId === deviceId) this.detach(client)
  }

  /** Fan-out hook called by main for global (non-pinned) session event streams only. */
  onSessionEvent(event: { type?: string }): void {
    const type = event.type ?? ''
    if (!REMOTE_EVENT_TYPES.has(type)) return
    this.broadcastGlobal(type, event)
  }

  /** Broadcasts updated remote control capabilities to every connected SSE client. */
  broadcastControl(capabilities: RemoteCapabilities): void {
    this.broadcast('control_update', capabilities)
  }

  broadcastSessionIndexUpdated(): void {
    this.broadcastGlobal('session_index_updated', {})
  }
  broadcastActivityUpdate(entry: unknown): void {
    this.broadcastGlobal('activity_update', entry)
  }
  broadcastNotificationsChanged(snapshot: unknown): void {
    this.broadcastGlobal('notifications_update', snapshot)
  }
  broadcastPermissionsChanged(): void {
    this.broadcastGlobal('permissions_changed', {})
  }
  broadcastReviewSeenChanged(snapshot: unknown): void {
    this.broadcastGlobal('review_seen_changed', snapshot)
  }
  broadcastExtensionUiRequest(request: ExtensionUiRequest): void {
    this.broadcastGlobal('extension_ui_request', request)
  }
  broadcastExtensionUiDismissed(id: string): void {
    this.broadcastGlobal('extension_ui_dismissed', { id })
  }
  broadcastFileTreeChanged(cwd: string): void {
    this.broadcastGlobal('file_tree_changed', { cwd })
  }
  broadcastGitStatusChanged(cwd: string, status: unknown): void {
    this.broadcastGlobal('git_status_changed', { cwd, status })
  }
  broadcastAgentChangedFiles(cwd: string, count: number, files: readonly unknown[]): void {
    this.broadcastGlobal('agent_changed_files', { cwd, count, files })
  }
  broadcastAgentReviewChanged(
    cwd: string | null | undefined,
    sessionKey: string | null | undefined,
    summary: unknown
  ): void {
    this.broadcastGlobal('agent_review_changed', {
      cwd: cwd ?? null,
      sessionKey: sessionKey ?? null,
      summary,
    })
  }
  broadcastConversationEvent(conversationId: number, event: Record<string, unknown>): void {
    const frame = formatSseFrame('session_event', { conversationId, event })
    for (const client of [...this.clients]) {
      if (client.conversationId === conversationId) this.writeFrame(client, frame)
    }
  }
  clientCount(): number {
    return this.clients.size
  }
  hasGlobalDeviceClient(deviceId: number): boolean {
    for (const c of this.clients) {
      if (c.deviceId === deviceId && (c.conversationId === null || c.multiplexed)) return true
    }
    return false
  }
  private emit(type: string, data: unknown, opts?: { globalOnly?: boolean; deviceId?: number }) {
    const entry = this.ringBuffer.record({ type, data, targetDeviceId: opts?.deviceId })
    const legacy = formatSseFrame(type, data)
    const mux = formatSseFrame(type, data, entry.id)
    const scoped = Boolean(opts?.globalOnly || opts?.deviceId !== undefined)
    for (const c of [...this.clients]) {
      if (opts?.deviceId !== undefined && c.deviceId !== opts.deviceId) continue
      if (scoped && c.conversationId !== null && !c.multiplexed) continue
      this.writeFrame(c, c.multiplexed ? mux : legacy)
    }
  }
  sendToDevice = (deviceId: number, type: string, data: unknown) =>
    this.emit(type, data, { deviceId })
  private broadcast = (type: string, data: unknown) => this.emit(type, data)
  private broadcastGlobal = (type: string, data: unknown) =>
    this.emit(type, data, { globalOnly: true })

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
    for (const client of [...this.clients]) this.writeFrame(client, ': keepalive\n\n')
  }
  private attachView(client: SseClient): void {
    startClientStreams({
      client,
      isAlive: () => this.clients.has(client),
      writeFrame: (frame) => this.writeFrame(client, frame),
      subscribeView: this.subscribeView,
      subscribeConversationView: this.subscribeConversationView,
      subscribeConversationEvents: this.extra?.subscribeConversationEvents,
    })
  }
  private cleanupClient(client: SseClient): void {
    this.clients.delete(client)
    if (this.clients.size === 0 && this.keepalive) {
      clearInterval(this.keepalive)
      this.keepalive = null
    }
    client.viewGeneration += 1
    const stop = client.stopView
    client.stopView = null
    if (stop) void stop().catch(() => undefined)
    const stopEvents = client.stopEvents
    client.stopEvents = null
    if (stopEvents) void stopEvents().catch(() => undefined)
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

export type { GateSnapshot }
