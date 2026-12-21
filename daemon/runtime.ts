import { RemoteAuth } from '../electron/remote/auth'
import { GateRegistry } from '../electron/remote/gates'
import type { RunningRemoteServer } from '../electron/remote/server'
import type { SseHub } from '../electron/remote/sse'
import { closeLocalWorkspaceFileSearch } from '../electron/services/localFileSearch'
import type { UnifiedDatabase } from '../electron/services/unifiedDb'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import { normalizeAllowedOrigins, resolveDaemonBind, type DaemonBindSpec } from './bind'
import type { RunningControlSocket } from './controlSocket'
import { FileSessionStore } from './fileSession'
import { resolveHeadlessHostConfig, type HostConfig } from './hostConfig'
import { loadHeadlessCredentialCipher, type HeadlessCipherSource } from './keyFile'
import { removeLocalAttachTokenFile } from './localAttach'
import { acquireDaemonLock, type DaemonLockHandle } from './lock'
import { startDaemonControlIfSupported } from './runtimeControl'
import type { InteractiveDaemonHandles } from './runtimeInteractive'
import { startDaemonHttpServer } from './runtimeServer'
import { createDaemonHostAndHub, openDaemonCoreStores } from './runtimeStores'
import { createDaemonUiEventController } from './runtimeUiEvents'

export interface OpenPiDaemonOptions {
  readonly dataDir?: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly localAttachToken?: boolean
  readonly allowNonLoopback?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly trustProxy?: boolean
  readonly controlEnabled?: boolean
  readonly keyFile?: string
  readonly controlSocket?: boolean
  readonly uiMode?: 'renderer' | 'pwa' | 'none'
  readonly workspaces?: readonly string[]
  readonly version?: string
  readonly shellDir?: string
  readonly webUiDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly onExternalStop?: () => void
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface RunningOpenPiDaemon {
  readonly hostConfig: HostConfig
  readonly bind: DaemonBindSpec
  readonly port: number
  readonly socketPath?: string
  readonly controlSocketPath?: string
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
  if (options.localAttachToken && bind.kind !== 'unix') {
    throw new Error('localAttachToken requires a Unix domain socket bind')
  }
  const allowedOrigins = normalizeAllowedOrigins(options.allowedOrigins)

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
        '[daemon] No master key configured (OPENPI_KEY_FILE / OPENPI_MASTER_KEY); encrypted credential stores are locked.'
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
    const wired = createDaemonHostAndHub({
      stores,
      cipher: loadedCipher.cipher,
      agentDir: hostConfig.agentDir,
      registry,
      uiEvents,
      isControlEnabled: () => controlEnabled,
      log,
    })
    durableMainHost = wired.durableMainHost
    hub = wired.hub
    unsubReview = wired.unsubReview
    const { onSessionIndexChanged, onNotificationsChanged, onPermissionsChanged } = wired
    const hostRef = durableMainHost
    const startedHttp = await startDaemonHttpServer({
      hostConfig,
      bind,
      allowedOrigins,
      trustProxy: options.trustProxy === true,
      cipherSource: loadedCipher.source,
      sessionIndex,
      permissionStore,
      notificationStore,
      host: hostRef,
      auth,
      registry,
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
      shellDir: options.shellDir,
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
    const uiMode =
      options.uiMode ?? (options.webUiDir ? 'renderer' : options.shellDir ? 'pwa' : 'none')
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
    lock.update(
      bind.kind === 'tcp'
        ? {
            state: 'running',
            host: bind.host,
            port: server.port,
            controlSocketPath: controlSocket?.socketPath,
          }
        : {
            state: 'running',
            socketPath: bind.socketPath,
            controlSocketPath: controlSocket?.socketPath,
          }
    )

    return {
      hostConfig,
      bind,
      port: server.port,
      socketPath: server.socketPath,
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
