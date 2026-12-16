import { safeStorage } from 'electron'
import type { SessionReady } from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
} from '../services/credentials/credentialStore'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { runStartupAuthSync } from './durableAuthSync'
import { buildAttachedConversationState } from './durableMainAttach'
import type { ActiveDurableContext } from './durableMainCommands'
import { createDurableCommandDeps } from './durableCommandDeps'
import { createDurableCommandQueue } from './durableMainCommandQueue'
import * as lifecycle from './durableMainLifecycle'
import { authorizeDurableSubagent, stopAuthorizedSubagent } from './durableSubagentAuth'
import { createDurableMainProviders } from './durableMainProviders'
import type * as mainTypes from './durableMainTypes'
import { createDurableMainActivity } from './durableMainActivity'
import { createDurableMainViewManager } from './durableMainViews'
import { createPendingPermissionController } from './pendingPermissionModes'

export type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'
export function createDurableMainHost(
  deps: mainTypes.DurableMainHostDeps
): mainTypes.DurableMainHost {
  const { unifiedDb, sessionIndex, getAgentDir, emitSidecarMessage, emitLoginEvent, log } = deps
  let modelsRuntimePromise: Promise<OpenPiModelsRuntime> | null = null
  let credentialStorePromise: Promise<SafeStorageCredentialStore> | null = null
  let authSyncPromise: Promise<void> | null = null
  let harnessPromise: Promise<MultiDurableHarness> | null = null
  let migrationsPromise: Promise<void> | null = null
  let active: ActiveDurableContext | null = null
  let stopActiveEvents: (() => Promise<void>) | null = null
  let attachGeneration = 0
  let closed = false
  const assertOpen = () => {
    if (closed) throw new Error('DurableMainHost is closed')
  }
  const activityHost = createDurableMainActivity({
    getHarness: () => getHarness(),
    getActiveConversationId: () => active?.conversationId ?? null,
    sessionIndex,
    hostDeps: deps,
    emitSidecarMessage,
  })
  const { uiGate, activity, resync: syncActivitySubscriptions } = activityHost
  const pendingPermissions = createPendingPermissionController({
    getActive: () => active,
    getHarness: () => getHarness(),
    permissionStore: deps.permissionStore,
  })

  const getCredentialStore = () => {
    assertOpen()
    return (credentialStorePromise ??= SafeStorageCredentialStore.open(
      unifiedDb.db,
      createElectronSafeStorageCipher(safeStorage)
    ))
  }
  const ensureAuthSynced = () =>
    closed
      ? Promise.resolve()
      : (authSyncPromise ??= getCredentialStore().then((credentialStore) =>
          runStartupAuthSync({
            agentDir: getAgentDir(),
            sessionIndex,
            credentialStore,
            safeStorageAvailable: safeStorage.isEncryptionAvailable(),
            emitWarning: (msg) => log('warn', `[auth-import] ${msg}`),
          })
        ))
  const getModelsRuntime = () => (
    assertOpen(),
    (modelsRuntimePromise ??= ensureAuthSynced()
      .then(getCredentialStore)
      .then((credentials) =>
        lifecycle.openMainModelsRuntime({ unifiedDb, credentials, getAgentDir, log })
      ))
  )
  const getHarness = () => (
    assertOpen(),
    (harnessPromise ??= getModelsRuntime().then(
      (runtime) => (assertOpen(), lifecycle.openMainMultiHarness({ ...deps, runtime, uiGate }))
    ))
  )
  const runMigrationsOnce = () =>
    closed
      ? Promise.resolve()
      : (migrationsPromise ??= lifecycle.runDurableStartupMigrations({
          getAgentDir,
          sessionIndex,
          getModelsRuntime,
          getHarness,
          log,
        }))
  const metaForConversation = (id: number) =>
    lifecycle.metaForDurableConversation(id, active, sessionIndex)
  const syncActiveSessionRow = (target?: ActiveDurableContext) =>
    lifecycle.syncDurableSessionRow(
      target ?? active,
      getHarness,
      sessionIndex,
      deps.onSessionIndexChanged
    )
  const stopEvents = async () => {
    if (stopActiveEvents) await stopActiveEvents().catch(() => undefined)
    stopActiveEvents = null
  }
  async function attachActiveConversation(
    params: lifecycle.AttachConversationParams
  ): Promise<SessionReady> {
    const gen = ++attachGeneration
    const [harness, runtime] = await Promise.all([getHarness(), getModelsRuntime()])
    const { ready, nextActive } = await buildAttachedConversationState(
      params,
      harness,
      runtime,
      deps.sessionIndex
    )
    if (closed || gen !== attachGeneration) return ready
    active = nextActive
    await stopEvents() // only after a successful build: a failed one keeps the current stream
    await syncActiveSessionRow()
    const stop = await harness.subscribeEvents(params.conversationId, (event) => {
      if (active && active.conversationId === params.conversationId) {
        if (event.type === 'agent_start') active.streaming = true
        if (event.type === 'agent_end') {
          active.streaming = false
          void syncActiveSessionRow().catch(() => undefined)
        }
      }
      deps.emitSidecarMessage({ type: 'session_event', event })
    })
    if (closed || gen !== attachGeneration) {
      await stop().catch(() => undefined)
      return ready
    }
    stopActiveEvents = stop
    const activeId = params.ownerTaskId == null ? params.conversationId : params.rootConversationId
    activity.setActive(activeId) // children have no `sessions` rows — view the root (Invariant #4)
    void syncActivitySubscriptions(harness)
    deps.onActiveConversationChanged?.()
    return ready
  }

  const providers = createDurableMainProviders({
    getAgentDir,
    sessionIndex,
    getCredentialStore,
    getModelsRuntime,
    emitLoginEvent,
    onError: (msg) => log('warn', msg),
  })
  const authorizeSubagentConversation = async (id: number) =>
    authorizeDurableSubagent(id, await getHarness(), sessionIndex, active?.cwd ?? null)
  const views = createDurableMainViewManager({
    getHarness,
    sessionIndex,
    getActiveCwd: () => active?.cwd ?? null,
    metaForConversation,
    authorizeSubagent: authorizeSubagentConversation,
  })
  const commandDeps = createDurableCommandDeps({
    getActive: () => active,
    isClosed: () => closed,
    getHarness,
    getModelsRuntime,
    sessionIndex,
    host: deps,
    syncActiveSessionRow,
    attach: attachActiveConversation,
  })
  const commandQueue = createDurableCommandQueue({
    getActive: () => active,
    isClosed: () => closed,
    assertOpen,
    commandDeps,
    onError: (type, err) =>
      deps.log(
        'error',
        `[durable] command ${type} failed: ${err instanceof Error ? err.message : String(err)}`
      ),
  })
  return {
    providers,
    warmup: runMigrationsOnce,
    getModelsRuntime,
    resolveDefaultSession: providers.resolveDefaultSession,
    getActiveModelInfo: () =>
      active?.model ? { provider: active.model.provider, modelId: active.model.id } : null,
    async startSession(cwd: string, options?: mainTypes.StartDurableSessionOptions) {
      assertOpen()
      await runMigrationsOnce()
      const [harness, runtime] = await Promise.all([getHarness(), getModelsRuntime()])
      return lifecycle.resolveAndAttachDurableSession({
        cwd,
        ...options,
        pendingPermissionMode: pendingPermissions.consumePendingMode(cwd, options?.workspacePath),
        agentDir: deps.getAgentDir(),
        sessionIndex: deps.sessionIndex,
        harness,
        runtime,
        attach: attachActiveConversation,
      })
    },
    sendCommand: commandQueue.sendCommand,
    requestCommand: commandQueue.requestCommand,
    resolveExtensionUi: (response) => uiGate.resolve(response),
    activitySnapshot: () => {
      void getHarness()
        .then((harness) => syncActivitySubscriptions(harness))
        .catch(() => undefined)
      return activityHost.snapshot()
    },
    markAllActivityViewed: activityHost.markAllViewed,
    removeActivity: activityHost.remove,
    restoreActivity: activityHost.restore,
    endRemoval: activityHost.endRemoval,
    async detachForeground(): Promise<void> {
      attachGeneration += 1
      await stopEvents()
      active = null
      activity.setActive(null)
      deps.onActiveConversationChanged?.()
    },
    async abortConversation(conversationId: number): Promise<void> {
      const wasActive = active?.conversationId === conversationId
      if (wasActive) {
        await stopEvents()
        active = null
        activity.setActive(null)
      }
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      if (harness?.hasConversation(conversationId))
        await harness.abort(conversationId).catch(() => undefined)
      if (wasActive) deps.onActiveConversationChanged?.()
    },
    exportConversation: async (id, targetPath) =>
      lifecycle.exportDurableConversationFile(
        id,
        targetPath,
        await getHarness(),
        deps.sessionIndex,
        active?.cwd ?? null
      ),
    getSessionTree: views.getSessionTree,
    getSessionTrajectory: views.getSessionTrajectory,
    getSessionHistoryPage: views.getSessionHistoryPage,
    subscribeConversationView: views.subscribeConversationView,
    unsubscribeConversationView: views.unsubscribeConversationView,
    subscribeActiveConversationView: (listener) =>
      closed || !active
        ? Promise.resolve(null)
        : views.subscribeListener(active.conversationId, listener),
    loadOlderEntries: views.loadOlderEntries,
    cleanupSender: views.cleanupSender,
    authorizeSubagentConversation,
    stopSubagent: async (parentId, selector) =>
      stopAuthorizedSubagent(parentId, selector, await getHarness(), sessionIndex),
    getRemoteExecutionEnv: async (targetId, remoteCwd) =>
      (await getHarness()).getRemoteExecutionEnv(targetId, remoteCwd),
    openRemoteTerminal: async (targetId, options) =>
      (await getHarness()).openRemoteTerminal(targetId, options),
    evictRemoteTarget: (id) =>
      void harnessPromise?.then((h) => h.evictRemoteTarget(id)).catch(() => undefined),
    onWorkspaceTrustChanged: async (cwd) =>
      void (await harnessPromise?.then((h) => h.syncWorkspaceTrust(cwd)).catch(() => undefined)),
    replayPendingUiGates: async () => {
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      await harness?.replayPendingUiGates().catch(() => undefined)
    },
    searchWorkspaceFiles: async (cwd, query, pageSize) => {
      const harness = await getHarness().catch(() => null)
      return harness ? harness.searchWorkspaceFiles(cwd, query, pageSize) : null
    },
    getActiveConversationPermission: pendingPermissions.getActive,
    setActiveConversationPermissionMode: pendingPermissions.setActiveMode,
    async close(): Promise<void> {
      closed = true
      attachGeneration += 1
      pendingPermissions.clear()
      providers.cancelAllLogins()
      uiGate.cancelAll()
      await commandQueue.drain(1500)
      await views.closeAll()
      await stopEvents()
      active = null
      await activityHost.close()
      await Promise.allSettled([
        authSyncPromise,
        migrationsPromise,
        modelsRuntimePromise,
        credentialStorePromise,
      ])
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      harnessPromise = null
      await harness?.close().catch(() => undefined)
    },
  }
}
