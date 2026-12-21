/** remote/remoteHost — owns the opt-in remote HTTP/SSE server and device/gate collaborators in Electron main. */

import path from 'node:path'
import type { SidecarCommand } from '../pi/hostProtocol'
import type { SessionAuthDeps } from '../session/sessionAuth'
import type { SessionIndexStore } from '../session/sessionIndex'
import { RemoteAuth } from './auth'
import type { RemoteDeviceRow } from './devices'
import { RemoteDeviceStore } from './devices'
import { GateRegistry, type GateSnapshot, type OpenedGate } from './gates'
import {
  clearDurablePending,
  interceptExtensionUi,
  resolveFromRenderer,
  withdrawFromPromptEnd,
  type ExtensionUiRelay,
} from './extensionUiBridge'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import type { SessionTrajectoryResponse } from '../../src/lib/ipc'
import { getBrowserAgentBridge } from '../services/browser/browserAgentBridge'
import type { RemoteCapabilities } from './protocol'
import { createRemoteHandlers } from './handlers'
import { SseHub, type RemoteViewSubscriber } from './sse'
import { resolveRemoteBind, startRemoteServer, type RunningRemoteServer } from './server'

export const REMOTE_PORT = 8787

export interface RemoteHostDeps {
  sessionIndex: () => SessionIndexStore | null
  sessionAuth: SessionAuthDeps
  port?: number
  /** Directory of the built PWA shell; shell routes 404 when absent. */
  shellDir?: string
  /** Optional Phase 9.4 command sink; absent keeps remote control unavailable. */
  dispatchCommand?: (command: SidecarCommand) => boolean
  /** Optional sanitized audit log sink for remote control commands. */
  onAudit?: (line: string) => void
  /** Optional durable ConversationView delta subscriber for SSE `view_patch` frames. */
  subscribeView?: RemoteViewSubscriber
  /** Optional durable trajectory loader for `GET /api/session/:id` on `durable://` sessions. */
  getDurableTrajectory?: (conversationId: number) => Promise<SessionTrajectoryResponse>
  /** Optional replay hook called when Remote enables so already-parked durable gates appear. */
  onRemoteEnabled?: () => Promise<void>
}

export interface RemoteToggleResult {
  port: number
}

export interface RemoteStatus {
  enabled: boolean
  port: number | null
  controlEnabled: boolean
}

export class RemoteHost {
  private server: RunningRemoteServer | null = null
  private hub: SseHub | null = null
  private registry: GateRegistry | null = null
  private auth: RemoteAuth | null = null
  private deviceStore: RemoteDeviceStore | null = null
  private controlEnabled = false
  private starting: Promise<RemoteToggleResult> | null = null

  constructor(private readonly deps: RemoteHostDeps) {}

  get isActive(): boolean {
    return this.server !== null
  }

  /** Idempotent enable. Resolves with the bound port for the Settings UI. */
  async enable(): Promise<RemoteToggleResult> {
    if (this.server) return { port: this.server.port }
    if (this.starting) return this.starting
    const index = this.deps.sessionIndex()
    if (!index) throw new Error('Remote requires the session index store')
    this.starting = this.doEnable(index).finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /** Idempotent kill switch; safe when already off. */
  async disable(): Promise<void> {
    if (this.starting) await this.starting.catch(() => undefined)
    const hub = this.hub
    const server = this.server
    this.server = null
    this.hub = null
    this.registry = null
    this.auth = null
    this.deviceStore = null
    this.controlEnabled = false
    clearDurablePending()
    hub?.stop()
    await server?.stop()
  }

  /** Fan-out hook: main forwards every validated session event here. */
  dispatchSessionEvent(event: { type?: string; id?: string }): void {
    // A bridged prompt's end withdraws its gate: the phone's card clears and a
    // late remote answer fails closed. Answers/cancels/aborts all land here.
    if (event.type === 'ui_prompt_end' && typeof event.id === 'string') {
      withdrawFromPromptEnd(event.id)
    }
    this.hub?.onSessionEvent(event)
  }

  /** Kills a device's access instantly: revocation plus any live SSE streams. */
  async revokeDevice(deviceId: number): Promise<boolean> {
    const revoked = (await this.auth?.revokeDevice(deviceId)) ?? false
    this.hub?.dropDevice(deviceId)
    return revoked
  }

  // ── Settings UI surface ─────────────────────────────────────────────
  status(): RemoteStatus {
    return {
      enabled: this.server !== null,
      port: this.server?.port ?? null,
      controlEnabled: this.capabilities().controlEnabled,
    }
  }
  setControlEnabled(enabled: boolean): void {
    if (enabled) this.requireEnabled()
    this.controlEnabled = enabled && this.server !== null
    this.notifyCapabilities()
  }
  notifyCapabilities(): void {
    this.hub?.broadcastControl(this.capabilities())
  }
  notifyActiveConversationChanged(): void {
    this.hub?.refreshViewSubscriptions()
  }

  private capabilities(): RemoteCapabilities {
    return {
      controlEnabled:
        this.server !== null && this.controlEnabled && Boolean(this.deps.dispatchCommand),
      hasActiveSession: this.deps.sessionAuth.getSessionState() !== null,
      browserAvailable: getBrowserAgentBridge() !== null,
    }
  }

  /** Shows the one 6-digit code; any previous pending pairing is replaced. */
  beginPairing = (): { code: string; expiresAt: number } => this.requireEnabled().beginPairing()
  cancelPairing = (): void => {
    this.auth?.cancelPending()
  }
  async devices(): Promise<Array<Omit<RemoteDeviceRow, 'tokenHash'>>> {
    const rows = (await this.deviceStore?.list()) ?? []
    return rows.map(({ tokenHash: _hash, ...row }) => row)
  }

  private requireEnabled(): RemoteAuth {
    if (!this.auth || !this.server) throw new Error('Remote is not enabled')
    return this.auth
  }

  pendingGates(): GateSnapshot[] {
    return this.registry?.listPending() ?? []
  }

  /** Bridge hop for desktop confirms; null when remote is off. */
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

  /** Desktop-side settlement of a bridged gate; false when remote won first. */
  settleBridgeGate(gateId: string, approved: boolean): boolean {
    return this.registry?.settleLocally(gateId, { approved, via: 'desktop' }) ?? false
  }

  /** Registry hop for extension UI prompts (confirms + preapply reviews). */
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

  /** Renderer answered a bridged prompt; 'drop' suppresses a second response. */
  resolveExtensionUiFromRenderer(response: ExtensionUiResponse): 'relay' | 'drop' {
    return resolveFromRenderer(response)
  }

  private async doEnable(index: SessionIndexStore): Promise<RemoteToggleResult> {
    try {
      const store = await RemoteDeviceStore.open(index.database)
      const auth = new RemoteAuth(store)
      const registry = new GateRegistry()
      const hub = new SseHub(registry, Date.now, () => this.capabilities(), this.deps.subscribeView)
      const control = this.deps.dispatchCommand
        ? {
            isControlEnabled: () => this.server !== null && this.controlEnabled,
            hasActiveSession: () => this.deps.sessionAuth.getSessionState() !== null,
            isBrowserAvailable: () => getBrowserAgentBridge() !== null,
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
        isBrowserAvailable: () => getBrowserAgentBridge() !== null,
      })
      const server = await startRemoteServer({
        auth,
        handlers,
        ...resolveRemoteBind(this.deps.port),
        hub,
        shellDir: this.deps.shellDir,
      })
      // Commit only once the socket is live: a failed enable leaves no state.
      this.auth = auth
      this.registry = registry
      this.hub = hub
      this.server = server
      this.deviceStore = store
      hub.start()
      void this.deps.onRemoteEnabled?.().catch(() => undefined)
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

// ── main.ts factory ──────────────────────────────────────────────────────────

export interface RemoteHostFactoryDeps {
  sessionIndex: () => SessionIndexStore | null
  getAgentDir: () => string
  getSessionState: () => SessionAuthDeps['getSessionState'] extends () => infer T ? T : never
  activeWorkspacePath: () => string | null
  shellDir?: string
  dispatchCommand?: (command: SidecarCommand) => boolean
  onAudit?: (line: string) => void
  subscribeView?: RemoteViewSubscriber
  getDurableTrajectory?: (conversationId: number) => Promise<SessionTrajectoryResponse>
  onRemoteEnabled?: () => Promise<void>
}

export function createRemoteHost(deps: RemoteHostFactoryDeps): RemoteHost {
  const { getAgentDir, getSessionState, sessionIndex, activeWorkspacePath, ...rest } = deps
  return new RemoteHost({
    ...rest,
    sessionIndex,
    sessionAuth: {
      getAgentDir,
      getSessionState,
      getSessionIndex: sessionIndex,
      activeWorkspacePath,
    },
  })
}

export const defaultShellDir = (paths: {
  packaged: boolean
  resourcesPath: string
  appPath: string
}): string =>
  paths.packaged ? path.join(paths.resourcesPath, 'pwa') : path.join(paths.appPath, 'out', 'pwa')
