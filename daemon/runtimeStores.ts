import path from 'node:path'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import type { GateRegistry } from '../server/remote/gates'
import type { RemoteCapabilities } from '../server/remote/protocol'
import { SseHub } from '../server/remote/sse'
import type { ProviderLoginEvent } from '../src/lib/ipc'
import { initAgentReviewStore } from '../server/services/agentReviewPersist'
import { onAgentReviewChanged } from '../server/services/agentReviewStore'
import { createArtifactStore, type ArtifactStore } from '../server/services/artifactStore'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import { createGondolinSecretStore } from '../server/services/gondolinSecretStore'
import { openPermissionStore, type PermissionStore } from '../server/services/permissionStore'
import { registerHardProtectedRoots } from '../server/services/protectedPaths'
import { createReviewSeenStore, type ReviewSeenStore } from '../server/services/reviewSeenStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../server/session/durableMainHost'
import {
  createNotificationStore,
  type NotificationStore,
} from '../server/session/notificationStore'
import {
  createRemoteTargetStore,
  type RemoteTargetStore,
} from '../server/session/remoteTargetStore'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { ConversationAttachmentStore } from './attachmentStore'
import {
  createSessionSearchIndex,
  type SessionSearchIndex,
} from '../server/session/sessionSearchIndex'
import type { DaemonBindSpec } from './bind'
import { knownProtectedDataRoots } from './hostConfig'
import { ensureLocalAttachToken } from './localAttach'
import { createDaemonPushWiring } from './pushWiring'
import { buildGondolinRpcMethods } from './rpc/gondolinMethods'
import { isRegisteredDurableSession, isWorkspaceRegistered } from './rpc/registeredConversation'
import type { RpcMethodSpec } from './rpc/types'
import type { DaemonUiEventController } from './runtimeUiEvents'
import { validateLocalWorkspacePath } from './workspaceGuard'

export interface OpenedDaemonStores {
  readonly unifiedDb: UnifiedDatabase
  readonly sessionIndex: SessionIndexStore
  readonly permissionStore: PermissionStore
  readonly reviewSeenStore: ReviewSeenStore
  readonly attachmentStore: ConversationAttachmentStore
  readonly sessionSearchIndex: SessionSearchIndex
  readonly artifactStore: ArtifactStore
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
  registerHardProtectedRoots(knownProtectedDataRoots(params.dataDir, { platform: params.platform }))
  const unifiedDb = await openUnifiedDatabase(path.join(params.dataDir, 'coca.sqlite'), {
    recoverOnCorrupt: false,
    onWarn: (message) => params.log('warn', message),
  })
  params.onOpenedDb(unifiedDb)
  const sessionIndex = await SessionIndexStore.open(unifiedDb.db)
  const attachmentStore = new ConversationAttachmentStore({ dataDir: params.dataDir })
  try {
    const activeRows = await unifiedDb.db.all<{ id: number }>(
      'select durable_conversation_id as id from sessions where deleted_at is null and durable_conversation_id is not null'
    )
    const activeIds = new Set<number>(activeRows.map((row) => row.id))
    attachmentStore.sweepOrphanedAttachmentDirs(activeIds)
  } catch {
    // Best-effort startup orphan sweep outside SQLite transactions.
  }
  for (const rawWorkspace of params.workspaces) {
    const canonical = validateLocalWorkspacePath(rawWorkspace, params.dataDir)
    await sessionIndex.upsertWorkspace(canonical)
  }
  const permissionStore = await openPermissionStore(unifiedDb.db, sessionIndex)
  const reviewSeenStore = createReviewSeenStore(unifiedDb.db)
  await initAgentReviewStore({ db: unifiedDb.db, dataDir: params.dataDir, log: params.log })
  const sessionSearchIndex = createSessionSearchIndex(unifiedDb.db)
  const artifactStore = createArtifactStore(unifiedDb.db)
  const notificationStore = createNotificationStore(unifiedDb.db, {
    registeredWorkspacesOnly: true,
  })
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
    reviewSeenStore,
    attachmentStore,
    sessionSearchIndex,
    artifactStore,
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
  allowedOrigins?: readonly string[]
  isControlEnabled: () => boolean
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): {
  durableMainHost: DurableMainHost
  hub: SseHub
  unsubReview: () => void
  onSessionIndexChanged: () => void
  onNotificationsChanged: () => Promise<void>
  onPermissionsChanged: () => void
  pushMethods: ReadonlyArray<[string, RpcMethodSpec]>
  bindProviderOAuth: (hooks: DaemonProviderOAuthHooks | null) => void
  bindMcpOAuth: (hooks: DaemonMcpOAuthHooks | null) => void
} {
  let hubRef: SseHub | null = null
  let hostRef: DurableMainHost | null = null
  let oauthHooks: DaemonProviderOAuthHooks | null = null
  let mcpOAuthHooks: DaemonMcpOAuthHooks | null = null
  const pushWiring = createDaemonPushWiring({
    db: params.stores.unifiedDb.db,
    cipher: params.cipher,
    auth: params.stores.auth,
    uiEvents: params.uiEvents,
    allowedOrigins: params.allowedOrigins ?? [],
    log: params.log,
  })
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
  const gondolinSecretStore = createGondolinSecretStore(params.stores.unifiedDb.db, params.cipher)
  const gondolinMethods = buildGondolinRpcMethods({
    secretStore: gondolinSecretStore,
    onAudit: (line) => params.log('info', line),
  })
  const durableMainHost = createDurableMainHost({
    unifiedDb: params.stores.unifiedDb,
    sessionIndex: params.stores.sessionIndex,
    credentialCipher: params.cipher,
    permissionStore: params.stores.permissionStore,
    gondolinSecretStore,
    resolveConversationReadOnlyDirs: (conversationId, rootConversationId) => {
      const dir = params.stores.attachmentStore.existingConversationDir(
        rootConversationId ?? conversationId
      )
      return dir ? [dir] : []
    },
    sessionSearchIndex: params.stores.sessionSearchIndex,
    isAuthorizedSessionSearchConversation: (id) =>
      isRegisteredDurableSession(params.stores.sessionIndex, id, { requireActive: true }),
    isWorkspaceRegistered: (wsPath) => isWorkspaceRegistered(params.stores.unifiedDb.db, wsPath),
    artifactStore: params.stores.artifactStore,
    getAgentDir: () => params.agentDir,
    emitSidecarMessage: (msg) => params.uiEvents.handleRuntimeMessage(msg, () => hostRef),
    emitLoginEvent: (event) => oauthHooks?.handleLoginEvent(event),
    onLoginSettled: (providerId) => oauthHooks?.handleLoginSettled(providerId),
    onActivityUpdate: (entry) => hubRef?.broadcastActivityUpdate(entry),
    captureNotification: async (input) => {
      await params.stores.notificationStore.insert(input)
      await onNotificationsChanged()
      pushWiring.notifyInbox(input)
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
  const unsubReviewRaw = onAgentReviewChanged((cwd, sessionKey, summary) =>
    hub.broadcastAgentReviewChanged(cwd, sessionKey, summary)
  )
  return {
    durableMainHost,
    hub,
    unsubReview: () => {
      unsubReviewRaw()
      pushWiring.close()
    },
    onSessionIndexChanged,
    onNotificationsChanged,
    onPermissionsChanged,
    pushMethods: [...pushWiring.methods, ...gondolinMethods],
    bindProviderOAuth: (hooks) => {
      oauthHooks = hooks
    },
    bindMcpOAuth: (hooks) => {
      mcpOAuthHooks = hooks
    },
  }
}
