import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { safeStorage } from 'electron'
import type { SessionReady } from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
} from '../services/credentials/credentialStore'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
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
import { createDurableMainProviders, toModelInfo } from './durableMainProviders'
import type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'
import { createMainExtensionUiGate } from './durableMainUiGate'
import { createDurableMainViewManager } from './durableMainViews'
import { durableSessionPath } from './durablePath'

export type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'

/** Main-process owner of the single multi-conversation Durable Harness (Stage 3.3). */

export function createDurableMainHost(deps: DurableMainHostDeps): DurableMainHost {
  const { unifiedDb, sessionIndex, getAgentDir, emitSidecarMessage, emitLoginEvent, log } = deps
  let modelsRuntimePromise: Promise<OpenPiModelsRuntime> | null = null
  let credentialStorePromise: Promise<SafeStorageCredentialStore> | null = null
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
  const getModelsRuntime = () => {
    assertOpen()
    return (modelsRuntimePromise ??= getCredentialStore().then((credentials) =>
      openMainModelsRuntime({ unifiedDb, credentials, getAgentDir, log })
    ))
  }
  const getHarness = () => {
    assertOpen()
    return (harnessPromise ??= getModelsRuntime().then((runtime) => {
      assertOpen()
      return openMainMultiHarness({ unifiedDb, sessionIndex, getAgentDir, runtime, uiGate, log })
    }))
  }
  const runMigrationsOnce = () =>
    closed
      ? Promise.resolve()
      : (migrationsPromise ??= runDurableStartupMigrations({
          getAgentDir,
          sessionIndex,
          getCredentialStore,
          getModelsRuntime,
          getHarness,
          log,
        }))
  const metaForConversation = (id: number) => metaForDurableConversation(id, active, sessionIndex)
  const syncActiveSessionRow = (target?: ActiveDurableContext) =>
    syncDurableSessionRow(target ?? active, getHarness, sessionIndex)
  const stopEvents = async () => {
    if (stopActiveEvents) await stopActiveEvents().catch(() => undefined)
    stopActiveEvents = null
  }
  async function attachActiveConversation(params: AttachConversationParams): Promise<SessionReady> {
    const gen = ++attachGeneration
    await stopEvents()
    const [harness, runtime] = await Promise.all([getHarness(), getModelsRuntime()])
    const [agent, stats] = await Promise.all([
      harness.agentState(params.conversationId),
      harness.stats(params.conversationId),
    ])
    const resolvedModel = agent.model
      ? runtime.models.getModel(agent.model.provider, agent.model.modelId)
      : undefined
    const model = resolvedModel ? toModelInfo(resolvedModel) : null
    const indexedTitle = deps.sessionIndex.getSessionTitle(
      durableSessionPath(params.conversationId)
    )
    const sessionName =
      stats.sessionName ??
      (indexedTitle && indexedTitle !== 'Untitled session' ? indexedTitle : null)
    const ownerTaskId = params.ownerTaskId ?? null
    const ready: SessionReady = {
      cwd: params.cwd,
      sessionFile: durableSessionPath(params.conversationId),
      sessionId: params.sessionId,
      sessionName,
      model,
      thinkingLevel: agent.thinkingLevel,
      runtime: 'durable',
      isSubSession: ownerTaskId !== null,
    }
    if (closed || gen !== attachGeneration) return ready
    active = {
      conversationId: params.conversationId,
      rootConversationId: params.rootConversationId,
      ownerTaskId,
      sessionId: params.sessionId,
      cwd: params.cwd,
      startedAt: params.startedAt,
      sessionName,
      model,
      thinkingLevel: agent.thinkingLevel,
      thinkingLevels: resolvedModel ? getSupportedThinkingLevels(resolvedModel) : [],
      streaming: false,
    }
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
    getModelsRuntime,
    emitLoginEvent,
    onError: (msg) => log('warn', msg),
  })
  const authorizeSubagentConversation = async (conversationId: number) =>
    authorizeDurableSubagent(conversationId, await getHarness(), sessionIndex, active?.cwd ?? null)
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
  const onCmdError = (type: string, err: unknown) =>
    deps.log(
      'error',
      `[durable] command ${type} failed: ${err instanceof Error ? err.message : String(err)}`
    )
  return {
    providers,
    warmup: () => runMigrationsOnce(),
    async startSession(cwd: string, options?: { sessionFile?: string }): Promise<SessionReady> {
      assertOpen()
      await runMigrationsOnce()
      const [harness, runtime] = await Promise.all([getHarness(), getModelsRuntime()])
      return resolveAndAttachDurableSession({
        cwd,
        sessionFile: options?.sessionFile,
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
    async close(): Promise<void> {
      closed = true
      attachGeneration += 1
      providers.cancelAllLogins()
      uiGate.cancelAll()
      await views.closeAll()
      await stopEvents()
      active = null
      await Promise.allSettled([migrationsPromise, modelsRuntimePromise, credentialStorePromise])
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      harnessPromise = null
      await harness?.close().catch(() => undefined)
    },
  }
}
