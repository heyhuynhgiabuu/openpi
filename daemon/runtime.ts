import { GateRegistry } from '../server/remote/gates'
import type { RunningRemoteServer } from '../server/remote/server'
import type { SseHub } from '../server/remote/sse'
import { detachAgentReviewStore } from '../server/services/agentReviewPersist'
import { closeLocalWorkspaceFileSearch } from '../server/services/localFileSearch'
import type { UnifiedDatabase } from '../server/services/unifiedDb'
import type { DurableMainHost } from '../server/session/durableMainHost'
import { normalizeAllowedOrigins, resolveDaemonBind } from './bind'
import { normalizeCfAccessTeam } from './cfAccess'
import { hasControlChars } from './cliFlags'
import type { RunningControlSocket } from './controlSocket'
import { withDataDirOverride } from './envVars'
import { FileSessionStore } from './fileSession'
import { resolveHeadlessHostConfig } from './hostConfig'
import { loadHeadlessCredentialCipher } from './keyFile'
import { removeLocalAttachTokenFile } from './localAttach'
import { resolveReservedSocketPaths } from './localListeners'
import { acquireDaemonLock } from './lock'
import { startDaemonControlIfSupported } from './runtimeControl'
import type { InteractiveDaemonHandles } from './runtimeInteractive'
import { startDaemonHttpServer } from './runtimeServer'
import { createDaemonHostAndHub, openDaemonCoreStores } from './runtimeStores'
import type { OpenPiDaemonOptions, RunningOpenPiDaemon } from './runtimeTypes'
import { createDaemonUiEventController } from './runtimeUiEvents'

export type { OpenPiDaemonOptions, RunningOpenPiDaemon }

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
    ? withDataDirOverride(env, options.dataDir)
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
  if (options.localAttachToken && bind.kind !== 'unix') {
    throw new Error('localAttachToken requires a Unix domain socket bind')
  }
  const allowedOrigins = normalizeAllowedOrigins(options.allowedOrigins)
  const cfAccess = options.cfAccess
    ? (() => {
        const team = normalizeCfAccessTeam(options.cfAccess.team)
        const aud = options.cfAccess.aud.trim()
        if (!aud || /\s/.test(aud) || hasControlChars(aud)) {
          throw new Error('cfAccessAud must be a non-empty token without control characters')
        }
        return { team, aud }
      })()
    : undefined

  // Acquire single-writer lock BEFORE opening SQLite or touching any credential state.
  const lock = acquireDaemonLock(hostConfig.dataDir, {
    version: hostConfig.version,
    state: 'starting',
    ...(bind.kind === 'tcp'
      ? { host: bind.host, port: bind.port }
      : { socketPath: bind.socketPath }),
  })

  let unifiedDb: UnifiedDatabase | null = null
  let durableMainHost: DurableMainHost | null = null
  let hub: SseHub | null = null
  let server: RunningRemoteServer | null = null
  let controlSocket: RunningControlSocket | null = null
  let unsubReview: (() => void) | null = null
  let unsubRevoke: (() => void) | null = null
  let interactive: InteractiveDaemonHandles | null = null
  let controlEnabled = options.controlEnabled === true
  let daemonState: 'starting' | 'running' | 'stopping' = 'starting'
  const fileSessions = new FileSessionStore()
  const registry = new GateRegistry()
  const uiEvents = createDaemonUiEventController(registry)

  const cleanup = async (): Promise<void> => {
    daemonState = 'stopping'
    try {
      lock.update({ state: 'stopping' })
    } catch {
      // Lock may already be released.
    }
    const activeControl = controlSocket
    controlSocket = null
    if (activeControl) await activeControl.stop().catch(() => undefined)
    unsubReview?.()
    unsubReview = null
    unsubRevoke?.()
    unsubRevoke = null
    fileSessions.clear()
    uiEvents.clear()
    interactive?.closeAll()
    interactive = null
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
    await detachAgentReviewStore().catch(() => undefined)
    const activeDb = unifiedDb
    unifiedDb = null
    if (activeDb) await activeDb.close().catch(() => undefined)
    lock.release()
  }

  try {
    const loadedCipher = loadHeadlessCredentialCipher({
      env,
      platform,
      keyFile: options.keyFile,
    })
    if (loadedCipher.source === 'unavailable') {
      log(
        'warn',
        '[daemon] No master key configured (COCA_KEY_FILE / COCA_MASTER_KEY); encrypted credential stores are locked.'
      )
    }

    const stores = await openDaemonCoreStores({
      dataDir: hostConfig.dataDir,
      bind,
      localAttachToken: options.localAttachToken === true,
      workspaces: options.workspaces ?? [],
      platform,
      log,
      onOpenedDb: (db) => {
        unifiedDb = db
      },
    })
    const { sessionIndex, permissionStore, notificationStore, deviceStore, auth, localAttach } =
      stores
    await fileSessions.init(stores.unifiedDb.db)
    const wired = createDaemonHostAndHub({
      stores,
      cipher: loadedCipher.cipher,
      agentDir: hostConfig.agentDir,
      registry,
      uiEvents,
      allowedOrigins,
      isControlEnabled: () => controlEnabled,
      log,
    })
    durableMainHost = wired.durableMainHost
    hub = wired.hub
    unsubReview = wired.unsubReview
    const { onSessionIndexChanged, onNotificationsChanged, onPermissionsChanged } = wired
    const hostRef = durableMainHost
    const reserved = resolveReservedSocketPaths(hostConfig.dataDir, {
      env,
      platform,
      includeControl: options.controlSocket !== false,
    })
    const startedHttp = await startDaemonHttpServer({
      hostConfig,
      platform,
      bind,
      localPort: options.localPort,
      localSocketPath: options.localSocketPath,
      preview: options.preview,
      ...reserved,
      allowedOrigins,
      trustProxy: options.trustProxy === true,
      cipherSource: loadedCipher.source,
      sessionIndex,
      permissionStore,
      reviewSeenStore: stores.reviewSeenStore,
      attachmentStore: stores.attachmentStore,
      sessionSearchIndex: stores.sessionSearchIndex,
      artifactStore: stores.artifactStore,
      notificationStore,
      remoteTargetStore: stores.remoteTargetStore,
      host: hostRef,
      auth,
      deviceStore,
      localAttachDeviceId: localAttach?.deviceId,
      cfAccess,
      uiEvents,
      hub,
      fileSessions,
      isControlEnabled: () => controlEnabled,
      onSessionIndexChanged,
      onNotificationsChanged,
      onPermissionsChanged,
      getDb: () => unifiedDb?.db,
      db: stores.unifiedDb.db,
      onDeviceRevoked: localAttach
        ? (deviceId) => {
            if (deviceId === localAttach.deviceId) removeLocalAttachTokenFile(localAttach.tokenPath)
          }
        : undefined,
      bindProviderOAuth: wired.bindProviderOAuth,
      bindMcpOAuth: wired.bindMcpOAuth,
      extraRpcMethods: wired.pushMethods,
      webUiDir: options.webUiDir,
      log,
    })
    interactive = startedHttp.interactive
    unsubRevoke = startedHttp.unsubRevoke
    server = startedHttp.server
    hub.start()
    // Warm up durable harness before replaying saved gates so parked approvals are immediately visible.
    await hostRef.warmup()
    await hostRef.replayPendingUiGates()
    const uiMode = options.uiMode ?? (options.webUiDir ? 'renderer' : 'none')
    daemonState = 'running'
    let stopPromise: Promise<void> | null = null
    const stop = (): Promise<void> => {
      if (stopPromise) return stopPromise
      daemonState = 'stopping'
      controlEnabled = false
      stopPromise = cleanup()
      return stopPromise
    }
    controlSocket = await startDaemonControlIfSupported({
      enabled: options.controlSocket !== false,
      env,
      platform,
      bind,
      port: server.port,
      localPort: startedHttp.localPort,
      localSocketPath: startedHttp.localSocketPath,
      uiMode,
      deps: {
        getState: () => daemonState,
        version: hostConfig.version,
        startedAt: lock.info.startedAt,
        dataDir: hostConfig.dataDir,
        isControlEnabled: () => controlEnabled,
        allowedOrigins,
        cipherSource: loadedCipher.source,
        auth,
        deviceStore,
        sessionIndex,
        onSessionIndexChanged,
        getLiveCounts: () => ({
          sseClients: hub?.clientCount() ?? 0,
          ptySessions: interactive?.ptyWs.activeSessionCount() ?? 0,
        }),
      },
      onExternalStop: () => {
        if (options.onExternalStop) options.onExternalStop()
        else void stop()
      },
      log,
    })
    lock.update({
      state: 'running',
      controlSocketPath: controlSocket?.socketPath,
      localPort: startedHttp.localPort,
      localSocketPath: startedHttp.localSocketPath,
      ...(bind.kind === 'tcp'
        ? { host: bind.host, port: server.port }
        : { socketPath: bind.socketPath }),
    })
    return {
      hostConfig,
      bind,
      port: server.port,
      socketPath: server.socketPath,
      localPort: startedHttp.localPort,
      localSocketPath: startedHttp.localSocketPath,
      previewPort: startedHttp.previewPort,
      controlSocketPath: controlSocket?.socketPath,
      cipherSource: loadedCipher.source,
      auth,
      lock,
      sessionIndex,
      unifiedDb: stores.unifiedDb,
      durableMainHost: hostRef,
      registry,
      stop,
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
