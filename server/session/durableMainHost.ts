import type { SessionReady } from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createMainGondolinHandle } from './durableGondolinWiring'
import { buildAttachedConversationState } from './durableMainAttach'
import type { ActiveDurableContext } from './durableMainCommands'
import { createDurableCommandDeps } from './durableCommandDeps'
import { createDurableCommandQueue } from './durableMainCommandQueue'
import * as lifecycle from './durableMainLifecycle'
import { createAuthorizedSubagentHandlers } from './durableSubagentAuth'
import { createDurableMainProviders } from './durableMainProviders'
import type * as mainTypes from './durableMainTypes'
import { createDurableMainActivity } from './durableMainActivity'
import { createDurableAuthHosts } from './durableMcpOAuth'
import { createDurableMainViewManager } from './durableMainViews'
import { createPendingPermissionController } from './pendingPermissionModes'

export type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'
export function createDurableMainHost(
  deps: mainTypes.DurableMainHostDeps
): mainTypes.DurableMainHost {
  const { unifiedDb, sessionIndex, getAgentDir, emitSidecarMessage, emitLoginEvent, log } = deps
  const gondolin = createMainGondolinHandle(deps)
  const { egressProxy } = gondolin
  let modelsRuntimePromise: Promise<OpenPiModelsRuntime> | null = null
  let harnessPromise: Promise<MultiDurableHarness> | null = null
  let migrationsPromise: Promise<void> | null = null
  let active: ActiveDurableContext | null = null
  let stopActiveEvents: (() => Promise<void>) | null = null
  let attachGeneration = 0
  let closed = false
  const assertOpen = () => {
    if (closed) throw new Error('DurableMainHost is closed')
  }
  const callHarness = async <T>(fn: (h: MultiDurableHarness) => Promise<T>) =>
    fn(await getHarness())
  const authHosts = createDurableAuthHosts({
    db: unifiedDb.db,
    cipher: deps.credentialCipher,
    sessionIndex,
    getAgentDir,
    isClosed: () => closed,
    assertOpen,
    log,
  })
  const { getCredentialStore, ensureAuthSynced, getMcpOAuth, getWebSearchStore } = authHosts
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
    (harnessPromise ??= Promise.all([
      getModelsRuntime(),
      authHosts.toMcpOAuthHooks(),
      getWebSearchStore(),
    ]).then(
      ([runtime, mcpOAuth, webSearchStore]) => (
        assertOpen(),
        lifecycle.openMainMultiHarness({
          ...deps,
          egressProxy,
          gondolinPool: gondolin.pool,
          runtime,
          uiGate,
          isGateConversationAllowed: activityHost.isGateConversationAllowed,
          mcpOAuth,
          webSearchStore,
        })
      )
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
      deps.sessionIndex,
      getAgentDir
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
    onLoginSettled: deps.onLoginSettled,
    openExternal: deps.openExternal,
    onError: (msg) => log('warn', msg),
  })
  const subagentHandlers = createAuthorizedSubagentHandlers({
    getHarness,
    sessionIndex,
    getActiveCwd: () => active?.cwd ?? null,
    getActiveConversationId: () => active?.conversationId ?? null,
  })
  const { closeAll: closeViews, ...viewHandlers } = createDurableMainViewManager({
    getHarness,
    getModelsRuntime,
    getAgentDir,
    sessionIndex,
    getActiveCwd: () => active?.cwd ?? null,
    metaForConversation,
    authorizeSubagent: subagentHandlers.authorizeSubagentConversation,
    admitConversation: activity.admitConversation,
    onSessionIndexChanged: deps.onSessionIndexChanged,
    assertOpen,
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
    onError: (type, err) => deps.log('error', `[durable] command ${type} failed: ${String(err)}`),
  })
  const withHarness = async (fn: (h: MultiDurableHarness) => Promise<unknown>): Promise<void> =>
    void (await harnessPromise?.then(fn).catch(() => undefined))
  return {
    providers,
    egressProxy,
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
    resolveExtensionUi: uiGate.resolve,
    resolveExtensionUiAsync: uiGate.resolveAsync,
    activitySnapshot: () => (
      void getHarness()
        .then(syncActivitySubscriptions)
        .catch(() => undefined),
      activityHost.snapshot()
    ),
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
      await Promise.allSettled([
        harness?.abort(conversationId, { background: true }),
        gondolin.evictConversation(conversationId),
      ])
      if (wasActive) deps.onActiveConversationChanged?.()
    },
    exportConversation: (id, dst) =>
      callHarness((h) =>
        lifecycle.exportDurableConversationFile(id, dst, h, deps.sessionIndex, active?.cwd ?? null)
      ),
    ...viewHandlers,
    subscribeActiveConversationView: (listener) =>
      closed || !active
        ? Promise.resolve(null)
        : viewHandlers.subscribeConversationViewListener(active.conversationId, listener),
    ...subagentHandlers,
    getRemoteExecutionEnv: (id, cwd) => callHarness((h) => h.getRemoteExecutionEnv(id, cwd)),
    openRemoteTerminal: (id, opts) => callHarness((h) => h.openRemoteTerminal(id, opts)),
    evictRemoteTarget: (id) =>
      void harnessPromise?.then((h) => h.evictRemoteTarget(id)).catch(() => undefined),
    onWorkspaceTrustChanged: (cwd) => withHarness((h) => h.syncWorkspaceTrust(cwd)),
    reloadMcp: (reloadOptions) => withHarness((h) => h.reloadMcp(reloadOptions)),
    reloadWebTools: () => Promise.resolve(harnessPromise).then((h) => h?.reloadWebTools()),
    getMcpOAuth,
    getWebSearchStore,
    replayPendingUiGates: () => withHarness((h) => h.replayPendingUiGates()),
    searchWorkspaceFiles: async (cwd, q, n) =>
      (await getHarness().catch(() => null))?.searchWorkspaceFiles(cwd, q, n) ?? null,
    getActiveConversationPermission: pendingPermissions.getActive,
    setActiveConversationPermissionMode: pendingPermissions.setActiveMode,
    getConversationSandboxStatus: async (id) =>
      gondolin.getConversationSandboxStatus(await getHarness().catch(() => null), id),
    evictGondolinConversation: (id) => gondolin.evictConversation(id),
    async close(): Promise<void> {
      closed = true
      attachGeneration += 1
      pendingPermissions.clear()
      providers.cancelAllLogins()
      uiGate.cancelAll()
      await commandQueue.drain(1500)
      await Promise.all([closeViews(), stopEvents(), activityHost.close()])
      active = null
      await Promise.allSettled([migrationsPromise, modelsRuntimePromise, authHosts.close()])
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      harnessPromise = null
      await Promise.allSettled([harness?.close(), gondolin.close()])
    },
  }
}
