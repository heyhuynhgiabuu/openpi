import path from 'node:path'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import type { GateRegistry } from '../electron/remote/gates'
import type { RemoteCapabilities } from '../electron/remote/protocol'
import { SseHub } from '../electron/remote/sse'
import type { ProviderLoginEvent } from '../src/lib/ipc'
import { onAgentReviewChanged } from '../electron/services/agentReviewStore'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { openPermissionStore, type PermissionStore } from '../electron/services/permissionStore'
import { registerHardProtectedRoots } from '../electron/services/protectedPaths'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import {
  createNotificationStore,
  type NotificationStore,
} from '../electron/session/notificationStore'
import {
  createRemoteTargetStore,
  type RemoteTargetStore,
} from '../electron/session/remoteTargetStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import type { DaemonBindSpec } from './bind'
import { ensureLocalAttachToken } from './localAttach'
import type { DaemonUiEventController } from './runtimeUiEvents'
import { validateLocalWorkspacePath } from './workspaceGuard'

export interface OpenedDaemonStores {
  readonly unifiedDb: UnifiedDatabase
  readonly sessionIndex: SessionIndexStore
  readonly permissionStore: PermissionStore
  readonly notificationStore: NotificationStore
  readonly remoteTargetStore: RemoteTargetStore
  readonly deviceStore: RemoteDeviceStore
  readonly auth: RemoteAuth
  readonly localAttach: { deviceId: number; tokenPath: string } | null
}

export async function openDaemonCoreStores(params: {
  dataDir: string
  bind: DaemonBindSpec
  localAttachToken: boolean
  workspaces: readonly string[]
  platform: NodeJS.Platform
  log: (level: 'info' | 'warn' | 'error', text: string) => void
  onOpenedDb: (db: UnifiedDatabase) => void
}): Promise<OpenedDaemonStores> {
  registerHardProtectedRoots([params.dataDir])
  const unifiedDb = await openUnifiedDatabase(path.join(params.dataDir, 'openpi.sqlite'), {
    recoverOnCorrupt: false,
    onWarn: (message) => params.log('warn', message),
  })
  params.onOpenedDb(unifiedDb)
  const sessionIndex = await SessionIndexStore.open(unifiedDb.db)
  for (const rawWorkspace of params.workspaces) {
    const canonical = validateLocalWorkspacePath(rawWorkspace, params.dataDir)
    await sessionIndex.upsertWorkspace(canonical)
  }
  const permissionStore = await openPermissionStore(unifiedDb.db, sessionIndex)
  const notificationStore = createNotificationStore(unifiedDb.db)
  const remoteTargetStore = createRemoteTargetStore(
    unifiedDb.db,
    path.join(params.dataDir, 'ssh_known_hosts')
  )
  const deviceStore = await RemoteDeviceStore.open(unifiedDb.db)
  const auth = new RemoteAuth(deviceStore)
  const localAttach =
    params.localAttachToken && params.bind.kind === 'unix'
      ? await ensureLocalAttachToken({
          dataDir: params.dataDir,
          deviceStore,
          platform: params.platform,
        })
      : null
  return {
    unifiedDb,
    sessionIndex,
    permissionStore,
    notificationStore,
    remoteTargetStore,
    deviceStore,
    auth,
    localAttach,
  }
}

export interface DaemonProviderOAuthHooks {
  handleLoginEvent(event: ProviderLoginEvent): void
  handleLoginSettled(providerId: string): void
  getPendingEventsForDevice(deviceId: number): ReadonlyArray<{ type: string; data: unknown }>
}

export interface DaemonMcpOAuthHooks {
  getPendingEventsForDevice(deviceId: number): ReadonlyArray<{ type: string; data: unknown }>
}

export function createDaemonHostAndHub(params: {
  stores: OpenedDaemonStores
  cipher: CredentialCipher
  agentDir: string
  registry: GateRegistry
  uiEvents: DaemonUiEventController
  isControlEnabled: () => boolean
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): {
  durableMainHost: DurableMainHost
  hub: SseHub
  unsubReview: () => void
  onSessionIndexChanged: () => void
  onNotificationsChanged: () => Promise<void>
  onPermissionsChanged: () => void
  bindProviderOAuth: (hooks: DaemonProviderOAuthHooks | null) => void
  bindMcpOAuth: (hooks: DaemonMcpOAuthHooks | null) => void
} {
  let hubRef: SseHub | null = null
  let hostRef: DurableMainHost | null = null
  let oauthHooks: DaemonProviderOAuthHooks | null = null
  let mcpOAuthHooks: DaemonMcpOAuthHooks | null = null
  const capabilities = (): RemoteCapabilities => ({
    controlEnabled: params.isControlEnabled(),
    hasActiveSession: false,
    browserAvailable: false,
    multiSession: true,
  })
  const onSessionIndexChanged = (): void => hubRef?.broadcastSessionIndexUpdated()
  const onNotificationsChanged = async (): Promise<void> => {
    const snapshot = await params.stores.notificationStore.snapshot().catch(() => null)
    if (snapshot) hubRef?.broadcastNotificationsChanged(snapshot)
  }
  const onPermissionsChanged = (): void => hubRef?.broadcastPermissionsChanged()
  const durableMainHost = createDurableMainHost({
    unifiedDb: params.stores.unifiedDb,
    sessionIndex: params.stores.sessionIndex,
    credentialCipher: params.cipher,
    permissionStore: params.stores.permissionStore,
    getAgentDir: () => params.agentDir,
    emitSidecarMessage: (msg) => params.uiEvents.handleRuntimeMessage(msg, () => hostRef),
    emitLoginEvent: (event) => oauthHooks?.handleLoginEvent(event),
    onLoginSettled: (providerId) => oauthHooks?.handleLoginSettled(providerId),
    onActivityUpdate: (entry) => hubRef?.broadcastActivityUpdate(entry),
    captureNotification: async (input) => {
      await params.stores.notificationStore.insert(input)
      await onNotificationsChanged()
    },
    onSessionIndexChanged,
    resolveSshTarget: (targetId) =>
      Promise.resolve(params.stores.remoteTargetStore.resolveSshTarget(targetId) ?? null),
    log: params.log,
  })
  hostRef = durableMainHost
  const hub = new SseHub(
    params.registry,
    Date.now,
    capabilities,
    undefined,
    (conversationId, listener) =>
      durableMainHost.subscribeConversationViewListener(conversationId, listener),
    {
      subscribeConversationEvents: (conversationId, listener) =>
        durableMainHost.subscribeConversationEventsListener(conversationId, listener),
      getPendingExtensionUiRequests: () => params.uiEvents.getPendingRequests(),
      getPendingDeviceEvents: (deviceId) => [
        ...(oauthHooks?.getPendingEventsForDevice(deviceId) ?? []),
        ...(mcpOAuthHooks?.getPendingEventsForDevice(deviceId) ?? []),
      ],
    }
  )
  hubRef = hub
  params.uiEvents.bindHub(hub)
  const unsubReview = onAgentReviewChanged((cwd, sessionKey, summary) =>
    hub.broadcastAgentReviewChanged(cwd, sessionKey, summary)
  )
  return {
    durableMainHost,
    hub,
    unsubReview,
    onSessionIndexChanged,
    onNotificationsChanged,
    onPermissionsChanged,
    bindProviderOAuth: (hooks) => {
      oauthHooks = hooks
    },
    bindMcpOAuth: (hooks) => {
      mcpOAuthHooks = hooks
    },
  }
}
