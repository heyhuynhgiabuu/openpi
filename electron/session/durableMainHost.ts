import { safeStorage } from 'electron'
import type { SessionReady } from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
} from '../services/credentials/credentialStore'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { runStartupAuthSync } from './durableAuthSync'
import { buildAttachedConversationState } from './durableMainAttach'
import { dispatchDurableCommand, type ActiveDurableContext } from './durableMainCommands'
import {
  exportDurableConversationFile,
  metaForDurableConversation,
  openMainModelsRuntime,
  openMainMultiHarness,
  resolveAndAttachDurableSession,
  runDurableStartupMigrations,
  syncDurableSessionRow,
  type AttachConversationParams,
} from './durableMainLifecycle'
import { authorizeDurableSubagent, stopAuthorizedSubagent } from './durableSubagentAuth'
import { createDurableMainProviders } from './durableMainProviders'
import type {
  DurableMainHost,
  DurableMainHostDeps,
  StartDurableSessionOptions,
} from './durableMainTypes'
import { createMainExtensionUiGate } from './durableMainUiGate'
import { createDurableMainViewManager } from './durableMainViews'

export type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'
export function createDurableMainHost(deps: DurableMainHostDeps): DurableMainHost {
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
  let commandChain: Promise<void> = Promise.resolve()
  const assertOpen = () => {
    if (closed) throw new Error('DurableMainHost is closed')
  }
  const uiGate = createMainExtensionUiGate({ emitSidecarMessage, log })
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
  const getModelsRuntime = () => {
    assertOpen()
    return (modelsRuntimePromise ??= ensureAuthSynced()
      .then(() => getCredentialStore())
      .then((credentials) => openMainModelsRuntime({ unifiedDb, credentials, getAgentDir, log })))
  }
  const getHarness = () => {
    assertOpen()
    return (harnessPromise ??= getModelsRuntime().then((runtime) => {
      assertOpen()
      return openMainMultiHarness({ ...deps, runtime, uiGate })
    }))
  }
  const runMigrationsOnce = () =>
    closed
      ? Promise.resolve()
      : (migrationsPromise ??= runDurableStartupMigrations({
          getAgentDir,
          sessionIndex,
          getModelsRuntime,
          getHarness,
          log,
        }))
  const metaForConversation = (id: number) => metaForDurableConversation(id, active, sessionIndex)
  const syncActiveSessionRow = (target?: ActiveDurableContext) =>
    syncDurableSessionRow(target ?? active, getHarness, sessionIndex, deps.onSessionIndexChanged)
  const stopEvents = async () => {
    if (stopActiveEvents) await stopActiveEvents().catch(() => undefined)
    stopActiveEvents = null
  }
  async function attachActiveConversation(params: AttachConversationParams): Promise<SessionReady> {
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
  const attachBranch = async (id: number, rootId: number, cwd: string, emitReady: boolean) => {
    const ready = await attachActiveConversation({
      conversationId: id,
      rootConversationId: rootId,
      cwd,
      sessionId: `durable-${id}`,
      startedAt: new Date().toISOString(),
    })
    if (emitReady) deps.emitSidecarMessage({ type: 'session_ready', payload: ready })
    return ready
  }
  const commandDeps = {
    getActive: () => active,
    getHarness,
    getModelsRuntime,
    getAgentDir: deps.getAgentDir,
    isWorkspaceTrusted: (cwd: string) => sessionIndex.isWorkspaceTrusted(cwd),
    emitMessage: deps.emitSidecarMessage,
    log: deps.log,
    syncActiveSessionRow,
    openForkedConversation: (id: number, rootId: number, cwd: string) =>
      attachBranch(id, rootId, cwd, false),
    switchActiveBranch: async (id: number, rootId: number, cwd: string) => {
      const ready = await attachBranch(id, rootId, cwd, false)
      if (!closed && active?.conversationId === id) {
        await sessionIndex.setDurableBranchHead(rootId, id)
        deps.emitSidecarMessage({ type: 'session_ready', payload: ready })
      }
      return ready
    },
    reloadActive: async () => {
      if (!active) throw new Error('No active durable session to reload')
      ;(await getHarness()).clearCaches()
      return attachActiveConversation({ ...active })
    },
  }
  const onCmdError = (type: string, err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    deps.log('error', `[durable] command ${type} failed: ${msg}`)
  }
  return {
    providers,
    warmup: runMigrationsOnce,
    getModelsRuntime,
    resolveDefaultSession: providers.resolveDefaultSession,
    getActiveModelInfo: () =>
      active?.model ? { provider: active.model.provider, modelId: active.model.id } : null,
    async startSession(cwd: string, options?: StartDurableSessionOptions): Promise<SessionReady> {
      assertOpen()
      await runMigrationsOnce()
      const [harness, runtime] = await Promise.all([getHarness(), getModelsRuntime()])
      return resolveAndAttachDurableSession({
        cwd,
        ...options,
        agentDir: deps.getAgentDir(),
        sessionIndex: deps.sessionIndex,
        harness,
        runtime,
        attach: attachActiveConversation,
      })
    },
    sendCommand(cmd: SidecarCommand): boolean {
      const target = active
      if (!target || closed) return false
      const targetDeps = {
        ...commandDeps,
        getActive: () => (active?.conversationId === target.conversationId ? active : target),
      }
      commandChain = commandChain.then(() =>
        closed
          ? undefined
          : dispatchDurableCommand(cmd, targetDeps).then(
              () => undefined,
              (err) => onCmdError(cmd.type, err)
            )
      )
      return true
    },
    async requestCommand<T extends SidecarMessage>(
      cmd: SidecarCommand & { requestId: string }
    ): Promise<T> {
      assertOpen()
      const response = await dispatchDurableCommand(cmd, commandDeps)
      if (!response) throw new Error(`Durable command "${cmd.type}" produced no response`)
      return response as T
    },
    resolveExtensionUi: (response) => uiGate.resolve(response),
    async detachForeground(): Promise<void> {
      attachGeneration += 1
      await stopEvents()
      active = null
      deps.onActiveConversationChanged?.()
    },
    async abortConversation(conversationId: number): Promise<void> {
      const wasActive = active?.conversationId === conversationId
      if (wasActive) {
        await stopEvents()
        active = null
      }
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      if (harness?.hasConversation(conversationId))
        await harness.abort(conversationId).catch(() => undefined)
      if (wasActive) deps.onActiveConversationChanged?.()
    },
    exportConversation: async (id, targetPath) =>
      exportDurableConversationFile(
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
    evictRemoteTarget: (targetId) => {
      void harnessPromise?.then((h) => h.evictRemoteTarget(targetId)).catch(() => undefined)
    },
    async close(): Promise<void> {
      closed = true
      attachGeneration += 1
      providers.cancelAllLogins()
      uiGate.cancelAll()
      await views.closeAll()
      await stopEvents()
      active = null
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
