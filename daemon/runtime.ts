import path from 'node:path'
import { RemoteAuth } from '../electron/remote/auth'
import { RemoteDeviceStore } from '../electron/remote/devices'
import { GateRegistry } from '../electron/remote/gates'
import type { RemoteCapabilities } from '../electron/remote/protocol'
import { startRemoteServer, type RunningRemoteServer } from '../electron/remote/server'
import { SseHub } from '../electron/remote/sse'
import { onAgentReviewChanged } from '../electron/services/agentReviewStore'
import { closeLocalWorkspaceFileSearch } from '../electron/services/localFileSearch'
import { openPermissionStore } from '../electron/services/permissionStore'
import { registerHardProtectedRoots } from '../electron/services/protectedPaths'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import { createDurableMainHost, type DurableMainHost } from '../electron/session/durableMainHost'
import { createNotificationStore } from '../electron/session/notificationStore'
import { createRemoteTargetStore } from '../electron/session/remoteTargetStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { normalizeAllowedOrigins, resolveDaemonBind, type DaemonBindSpec } from './bind'
import { FileSessionStore } from './fileSession'
import { resolveHeadlessHostConfig, type HostConfig } from './hostConfig'
import { loadHeadlessCredentialCipher, type HeadlessCipherSource } from './keyFile'
import { acquireDaemonLock, type DaemonLockHandle } from './lock'
import { buildDaemonFileRoutes, buildDaemonRemoteHandlers, buildDaemonRpc } from './remoteWiring'
import { createDaemonUiEventController } from './runtimeUiEvents'
import { buildWebUiManifest, serveWebUiRequest } from './webUi'
import { validateLocalWorkspacePath } from './workspaceGuard'

export interface OpenPiDaemonOptions {
  readonly dataDir?: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly allowNonLoopback?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly trustProxy?: boolean
  readonly controlEnabled?: boolean
  readonly workspaces?: readonly string[]
  readonly version?: string
  readonly shellDir?: string
  readonly webUiDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface RunningOpenPiDaemon {
  readonly hostConfig: HostConfig
  readonly bind: DaemonBindSpec
  readonly port: number
  readonly socketPath?: string
  readonly cipherSource: HeadlessCipherSource
  readonly auth: RemoteAuth
  readonly lock: DaemonLockHandle
  readonly sessionIndex: SessionIndexStore
  readonly unifiedDb: UnifiedDatabase
  readonly durableMainHost: DurableMainHost
  readonly registry: GateRegistry
  stop(): Promise<void>
}

export async function startOpenPiDaemon(
  options: OpenPiDaemonOptions = {}
): Promise<RunningOpenPiDaemon> {
  const env: NodeJS.ProcessEnv = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const log =
    options.log ??
    ((level: 'info' | 'warn' | 'error', text: string) => {
      if (level === 'error') console.error(text)
      else if (level === 'warn') console.warn(text)
      else console.log(text)
    })

  const effectiveEnv: NodeJS.ProcessEnv = options.dataDir
    ? { ...env, OPENPI_DATA_DIR: options.dataDir }
    : env
  const hostConfig = resolveHeadlessHostConfig({
    env: effectiveEnv,
    platform,
    version: options.version ?? '0.11.1',
  })
  const bind = resolveDaemonBind({
    host: options.host,
    port: options.port,
    socketPath: options.socketPath,
    allowNonLoopback: options.allowNonLoopback,
    platform,
  })
  const allowedOrigins = normalizeAllowedOrigins(options.allowedOrigins)

  // Acquire single-writer lock BEFORE opening SQLite or touching any credential state.
  const lock = acquireDaemonLock(hostConfig.dataDir, {
    version: hostConfig.version,
    ...(bind.kind === 'tcp'
      ? { host: bind.host, port: bind.port }
      : { socketPath: bind.socketPath }),
  })

  let unifiedDb: UnifiedDatabase | null = null
  let durableMainHost: DurableMainHost | null = null
  let hub: SseHub | null = null
  let server: RunningRemoteServer | null = null
  let unsubReview: (() => void) | null = null
  let controlEnabled = options.controlEnabled === true
  const fileSessions = new FileSessionStore()
  const registry = new GateRegistry()
  const uiEvents = createDaemonUiEventController(registry)

  const cleanup = async (): Promise<void> => {
    unsubReview?.()
    unsubReview = null
    fileSessions.clear()
    uiEvents.clear()
    const activeServer = server
    server = null
    if (activeServer) await activeServer.stop().catch(() => undefined)
    await closeLocalWorkspaceFileSearch(true).catch(() => undefined)
    const activeHub = hub
    hub = null
    activeHub?.stop()
    const activeHost = durableMainHost
    durableMainHost = null
    if (activeHost) await activeHost.close().catch(() => undefined)
    const activeDb = unifiedDb
    unifiedDb = null
    if (activeDb) await activeDb.close().catch(() => undefined)
    lock.release()
  }

  try {
    const loadedCipher = loadHeadlessCredentialCipher({ env, platform })
    if (loadedCipher.source === 'unavailable') {
      log(
        'warn',
        '[daemon] No master key configured (OPENPI_KEY_FILE / OPENPI_MASTER_KEY); encrypted credential stores are locked.'
      )
    }

    registerHardProtectedRoots([hostConfig.dataDir])
    unifiedDb = await openUnifiedDatabase(path.join(hostConfig.dataDir, 'openpi.sqlite'), {
      recoverOnCorrupt: false,
      onWarn: (message) => log('warn', message),
    })
    const sessionIndex = await SessionIndexStore.open(unifiedDb.db)
    for (const rawWorkspace of options.workspaces ?? []) {
      const canonical = validateLocalWorkspacePath(rawWorkspace, hostConfig.dataDir)
      await sessionIndex.upsertWorkspace(canonical)
    }
    const permissionStore = await openPermissionStore(unifiedDb.db, sessionIndex)
    const notificationStore = createNotificationStore(unifiedDb.db)
    const remoteTargetStore = createRemoteTargetStore(
      unifiedDb.db,
      path.join(hostConfig.dataDir, 'ssh_known_hosts')
    )
    const deviceStore = await RemoteDeviceStore.open(unifiedDb.db)
    const auth = new RemoteAuth(deviceStore)

    const capabilities = (): RemoteCapabilities => ({
      controlEnabled,
      hasActiveSession: false,
      browserAvailable: false,
      multiSession: true,
    })
    const onSessionIndexChanged = (): void => {
      hub?.broadcastSessionIndexUpdated()
    }
    const onNotificationsChanged = async (): Promise<void> => {
      const snapshot = await notificationStore.snapshot().catch(() => null)
      if (snapshot) hub?.broadcastNotificationsChanged(snapshot)
    }
    const onPermissionsChanged = (): void => {
      hub?.broadcastPermissionsChanged()
    }

    durableMainHost = createDurableMainHost({
      unifiedDb,
      sessionIndex,
      credentialCipher: loadedCipher.cipher,
      permissionStore,
      getAgentDir: () => hostConfig.agentDir,
      emitSidecarMessage: (msg) => uiEvents.handleRuntimeMessage(msg, () => durableMainHost),
      emitLoginEvent: () => undefined,
      onActivityUpdate: (entry) => hub?.broadcastActivityUpdate(entry),
      captureNotification: async (input) => {
        await notificationStore.insert(input)
        await onNotificationsChanged()
      },
      onSessionIndexChanged,
      resolveSshTarget: (targetId) =>
        Promise.resolve(remoteTargetStore.resolveSshTarget(targetId) ?? null),
      log,
    })

    const hostRef = durableMainHost
    hub = new SseHub(
      registry,
      Date.now,
      capabilities,
      undefined,
      (conversationId, listener) =>
        hostRef.subscribeConversationViewListener(conversationId, listener),
      {
        subscribeConversationEvents: (conversationId, listener) =>
          hostRef.subscribeConversationEventsListener(conversationId, listener),
        getPendingExtensionUiRequests: () => uiEvents.getPendingRequests(),
      }
    )
    uiEvents.bindHub(hub)
    unsubReview = onAgentReviewChanged((cwd, sessionKey, summary) =>
      hub?.broadcastAgentReviewChanged(cwd, sessionKey, summary)
    )
    const wiringDeps = {
      agentDir: hostConfig.agentDir,
      dataDir: hostConfig.dataDir,
      version: hostConfig.version,
      cipherSource: loadedCipher.source,
      sessionIndex,
      permissionStore,
      notificationStore,
      host: hostRef,
      registry,
      uiEvents,
      isControlEnabled: () => controlEnabled,
      onSessionIndexChanged,
      onNotificationsChanged,
      onPermissionsChanged,
      onFileTreeChanged: (cwd: string) => hub?.broadcastFileTreeChanged(cwd),
      onGitStatusChanged: (cwd: string, status: unknown) =>
        hub?.broadcastGitStatusChanged(cwd, status),
      db: unifiedDb.db,
      log,
    }
    const handlers = buildDaemonRemoteHandlers(wiringDeps)
    const rpc = buildDaemonRpc(wiringDeps)
    const webUiManifest = options.webUiDir ? buildWebUiManifest(options.webUiDir) : null

    const serverOptions = {
      auth,
      handlers,
      port: bind.kind === 'tcp' ? bind.port : 0,
      host: bind.kind === 'tcp' ? bind.host : undefined,
      socketPath: bind.kind === 'unix' ? bind.socketPath : undefined,
      allowedOrigins,
      trustProxy: options.trustProxy === true,
      authorizeConversationEvents: (conversationId: number) =>
        hostRef.isConversationAuthorized(conversationId),
      hub,
      shellDir: options.shellDir,
      serveWebUi: webUiManifest
        ? (pathname: string, response: import('node:http').ServerResponse) =>
            serveWebUiRequest(webUiManifest, pathname, response)
        : undefined,
      rpc,
      fileRoutes: buildDaemonFileRoutes({
        fileSessions,
        auth,
        dataDir: hostConfig.dataDir,
        sessionIndex,
        getDb: () => unifiedDb?.db,
      }),
    }
    server = await startRemoteServer(serverOptions)
    hub.start()
    // Warm up durable harness before replaying saved gates so parked approvals are immediately visible.
    await hostRef.warmup()
    await hostRef.replayPendingUiGates()

    if (bind.kind === 'tcp') {
      lock.update({ host: bind.host, port: server.port })
    } else {
      lock.update({ socketPath: bind.socketPath })
    }

    let stopPromise: Promise<void> | null = null
    const stop = (): Promise<void> => {
      if (stopPromise) return stopPromise
      controlEnabled = false
      stopPromise = cleanup()
      return stopPromise
    }

    return {
      hostConfig,
      bind,
      port: server.port,
      socketPath: server.socketPath,
      cipherSource: loadedCipher.source,
      auth,
      lock,
      sessionIndex,
      unifiedDb,
      durableMainHost: hostRef,
      registry,
      stop,
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
