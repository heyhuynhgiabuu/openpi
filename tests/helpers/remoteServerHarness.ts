import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import type { SessionTrajectoryResponse } from '../../src/lib/ipc'
import type { SidecarCommand } from '../../electron/pi/hostProtocol'
import { RemoteAuth } from '../../electron/remote/auth'
import { RemoteDeviceStore } from '../../electron/remote/devices'
import {
  clearDurablePending,
  interceptExtensionUi,
  withdrawFromPromptEnd,
  type ExtensionUiRelay,
} from '../../electron/remote/extensionUiBridge'
import { GateRegistry, type GateSnapshot, type OpenedGate } from '../../electron/remote/gates'
import { createRemoteHandlers } from '../../electron/remote/handlers'
import type { RemoteCapabilities } from '../../electron/remote/protocol'
import {
  resolveRemoteBind,
  startRemoteServer,
  type RunningRemoteServer,
} from '../../electron/remote/server'
import { SseHub, type RemoteViewSubscriber } from '../../electron/remote/sse'
import type { SessionAuthDeps } from '../../electron/session/sessionAuth'
import type { SessionIndexStore } from '../../electron/session/sessionIndex'

export const REMOTE_PORT = 8787

export interface RemoteServerHarnessDeps {
  sessionIndex: () => SessionIndexStore | null
  sessionAuth: SessionAuthDeps
  port?: number
  dispatchCommand?: (command: SidecarCommand) => boolean
  onAudit?: (line: string) => void
  subscribeView?: RemoteViewSubscriber
  getDurableTrajectory?: (conversationId: number) => Promise<SessionTrajectoryResponse>
}

export class RemoteServerHarness {
  private server: RunningRemoteServer | null = null
  private hub: SseHub | null = null
  private registry: GateRegistry | null = null
  private auth: RemoteAuth | null = null
  private controlEnabled = false
  private starting: Promise<{ port: number }> | null = null

  constructor(private readonly deps: RemoteServerHarnessDeps) {}

  get isActive(): boolean {
    return this.server !== null
  }

  async enable(): Promise<{ port: number }> {
    if (this.server) return { port: this.server.port }
    if (this.starting) return this.starting
    const index = this.deps.sessionIndex()
    if (!index) throw new Error('Remote requires the session index store')
    this.starting = this.doEnable(index.database).finally(() => {
      this.starting = null
    })
    return this.starting
  }

  async disable(): Promise<void> {
    if (this.starting) await this.starting.catch(() => undefined)
    const hub = this.hub
    const server = this.server
    this.server = null
    this.hub = null
    this.registry = null
    this.auth = null
    this.controlEnabled = false
    clearDurablePending()
    hub?.stop()
    await server?.stop()
  }

  status(): { enabled: boolean; port: number | null; controlEnabled: boolean } {
    return {
      enabled: this.server !== null,
      port: this.server?.port ?? null,
      controlEnabled: this.capabilities().controlEnabled,
    }
  }

  setControlEnabled(enabled: boolean): void {
    if (enabled && (!this.auth || !this.server)) throw new Error('Remote is not enabled')
    this.controlEnabled = enabled && this.server !== null
    this.notifyCapabilities()
  }

  notifyCapabilities(): void {
    this.hub?.broadcastControl(this.capabilities())
  }

  beginPairing(): { code: string; expiresAt: number } {
    if (!this.auth || !this.server) throw new Error('Remote is not enabled')
    return this.auth.beginPairing()
  }

  dispatchSessionEvent(event: { type?: string; id?: string }): void {
    if (event.type === 'ui_prompt_end' && typeof event.id === 'string') {
      withdrawFromPromptEnd(event.id)
    }
    this.hub?.onSessionEvent(event)
  }

  pendingGates(): GateSnapshot[] {
    return this.registry?.listPending() ?? []
  }

  openBridgeGate(input: {
    title: string
    summary: string
    payload?: unknown
    ttlMs: number
  }): OpenedGate | null {
    if (!this.registry || !this.server) return null
    return this.registry.open({
      kind: 'confirm',
      title: input.title,
      summary: input.summary,
      payload: input.payload,
      ttlMs: input.ttlMs,
    })
  }

  settleBridgeGate(gateId: string, approved: boolean): boolean {
    return this.registry?.settleLocally(gateId, { approved, via: 'desktop' }) ?? false
  }

  bridgeExtensionUi(request: ExtensionUiRequest, relay: ExtensionUiRelay): boolean {
    const registry = this.registry
    if (!this.server || !registry) return false
    return interceptExtensionUi({
      request,
      openGate: (gate) =>
        registry.open({
          kind: gate.kind ?? 'confirm',
          title: gate.title,
          summary: gate.summary,
          attribution: gate.attribution,
          payload: gate.payload,
          ttlMs: gate.ttlMs,
        }),
      settle: (gate, approved) =>
        registry.settleLocally(gate.gate.id, { approved, via: 'desktop' }),
      withdraw: (gate) => registry.withdraw(gate.gate.id),
      relay,
    })
  }

  private capabilities(): RemoteCapabilities {
    return {
      controlEnabled:
        this.server !== null && this.controlEnabled && Boolean(this.deps.dispatchCommand),
      hasActiveSession: this.deps.sessionAuth.getSessionState() !== null,
      browserAvailable: false,
    }
  }

  private async doEnable(db: SqliteDatabase): Promise<{ port: number }> {
    try {
      const store = await RemoteDeviceStore.open(db)
      const auth = new RemoteAuth(store)
      const registry = new GateRegistry()
      const hub = new SseHub(registry, Date.now, () => this.capabilities(), this.deps.subscribeView)
      const control = this.deps.dispatchCommand
        ? {
            isControlEnabled: () => this.server !== null && this.controlEnabled,
            hasActiveSession: () => this.deps.sessionAuth.getSessionState() !== null,
            isBrowserAvailable: () => false,
            dispatchCommand: this.deps.dispatchCommand,
            onAudit: this.deps.onAudit,
          }
        : undefined
      const handlers = createRemoteHandlers({
        auth: this.deps.sessionAuth,
        sessionIndex: this.deps.sessionIndex,
        getDurableTrajectory: this.deps.getDurableTrajectory,
        registry,
        control,
        isBrowserAvailable: () => false,
      })
      const server = await startRemoteServer({
        auth,
        handlers,
        ...resolveRemoteBind(this.deps.port),
        hub,
      })
      this.auth = auth
      this.registry = registry
      this.hub = hub
      this.server = server
      hub.start()
      return { port: server.port }
    } catch (error) {
      this.auth = null
      this.registry = null
      this.hub = null
      this.server = null
      throw error
    }
  }
}

export type { ExtensionUiResponse }
