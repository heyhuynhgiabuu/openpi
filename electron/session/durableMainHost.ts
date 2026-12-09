import path from 'node:path'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { safeStorage } from 'electron'
import type { SessionReady } from '../../src/lib/ipc'
import { readPolicyPreferences } from '../../src/lib/policyPreferences'
import { openMultiDurableHarness } from '../pi/durable/multiHarness'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { SidecarCommand, SidecarMessage } from '../pi/sidecar'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
} from '../services/credentials/credentialStore'
import { SqliteModelsStore } from '../services/credentials/modelsCacheStore'
import { createOpenPiModels, type OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { dispatchDurableCommand, type ActiveDurableContext } from './durableMainCommands'
import {
  exportDurableConversationFile,
  metaForDurableConversation,
  resolveAndAttachDurableSession,
  runDurableStartupMigrations,
  syncDurableSessionRow,
  type AttachConversationParams,
} from './durableMainLifecycle'
import { createDurableMainProviders, toModelInfo } from './durableMainProviders'
import type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'
import { createMainExtensionUiGate, DURABLE_REVIEW_TIMEOUT_MS } from './durableMainUiGate'
import { createDurableMainViewManager } from './durableMainViews'
import { durableSessionPath } from './durablePath'

export type { DurableMainHost, DurableMainHostDeps } from './durableMainTypes'

/**
 * Main-process owner of the single multi-conversation Durable Harness (Stage 3.3).
 * Wires unified `openpi.sqlite`, `SafeStorageCredentialStore`, `OpenPiModelsRuntime`,
 * one-time migrations, extension UI / review gates, and `IPC.CONVERSATION_VIEW_*` with
 * ZERO sidecar processes spawned.
 */

export function createDurableMainHost(deps: DurableMainHostDeps): DurableMainHost {
  let modelsRuntimePromise: Promise<OpenPiModelsRuntime> | null = null
  let credentialStorePromise: Promise<SafeStorageCredentialStore> | null = null
  let harnessPromise: Promise<MultiDurableHarness> | null = null
  let migrationsPromise: Promise<void> | null = null
  let active: ActiveDurableContext | null = null
  let stopActiveEvents: (() => Promise<void>) | null = null
  let attachGeneration = 0
  let closed = false

  const assertOpen = (): void => {
    if (closed) throw new Error('DurableMainHost is closed')
  }

  const uiGate = createMainExtensionUiGate({
    emitSidecarMessage: deps.emitSidecarMessage,
    log: deps.log,
  })
  const getCredentialStore = () => {
    assertOpen()
    return (credentialStorePromise ??= SafeStorageCredentialStore.open(
      deps.unifiedDb.db,
      createElectronSafeStorageCipher(safeStorage)
    ))
  }
  const getModelsRuntime = () => {
    assertOpen()
    return (modelsRuntimePromise ??= Promise.all([
      getCredentialStore(),
      SqliteModelsStore.open(deps.unifiedDb.db),
    ]).then(([credentials, modelsStore]) =>
      createOpenPiModels({
        credentials,
        modelsStore,
        modelsJsonPath: path.join(deps.getAgentDir(), 'models.json'),
        onDiagnostic: (diag) => deps.log(diag.type === 'info' ? 'info' : 'warn', diag.message),
      })
    ))
  }
  const getHarness = () => {
    assertOpen()
    return (harnessPromise ??= getModelsRuntime().then((runtime) => {
      assertOpen()
      return openMultiDurableHarness({
        storage: deps.unifiedDb.storage,
        models: runtime.models,
        userAgentDir: deps.getAgentDir(),
        isWorkspaceTrusted: (cwd) => deps.sessionIndex.isWorkspaceTrusted(cwd),
        policy: { ask: uiGate.ask, timeoutMs: DURABLE_REVIEW_TIMEOUT_MS },
        review: {
          enabled: false,
          isEnabled: () =>
            readPolicyPreferences((k) => deps.sessionIndex.getPref(k)).preApplyReview,
          ask: uiGate.ask,
          timeoutMs: DURABLE_REVIEW_TIMEOUT_MS,
        },
        onReport: (report) => {
          const level = report.kind === 'task_interrupted' ? 'warn' : 'error'
          const detail = report.error instanceof Error ? report.error.message : String(report.error)
          deps.log(level, `[durable] ${report.kind}: ${detail}`)
        },
      })
    }))
  }
  const runMigrationsOnce = () => {
    if (closed) return Promise.resolve()
    return (migrationsPromise ??= runDurableStartupMigrations({
      getAgentDir: deps.getAgentDir,
      sessionIndex: deps.sessionIndex,
      getCredentialStore,
      getModelsRuntime,
      getHarness,
      log: deps.log,
    }))
  }

  const metaForConversation = (conversationId: number) =>
    metaForDurableConversation(conversationId, active, deps.sessionIndex)

  const syncActiveSessionRow = (): Promise<void> =>
    syncDurableSessionRow(active, getHarness, deps.sessionIndex)

  async function attachActiveConversation(params: AttachConversationParams): Promise<SessionReady> {
    const gen = ++attachGeneration
    if (stopActiveEvents) {
      await stopActiveEvents().catch(() => undefined)
      stopActiveEvents = null
    }
    const [harness, runtime] = await Promise.all([getHarness(), getModelsRuntime()])
    const agent = await harness.agentState(params.conversationId)
    const resolvedModel = agent.model
      ? runtime.models.getModel(agent.model.provider, agent.model.modelId)
      : undefined
    const model = resolvedModel ? toModelInfo(resolvedModel) : null
    const stats = await harness.stats(params.conversationId)
    const sessionName = stats.sessionName ?? null

    const ready: SessionReady = {
      cwd: params.cwd,
      sessionFile: durableSessionPath(params.conversationId),
      sessionId: params.sessionId,
      sessionName,
      model,
      thinkingLevel: agent.thinkingLevel,
      runtime: 'durable',
    }
    if (closed || gen !== attachGeneration) return ready

    active = {
      conversationId: params.conversationId,
      rootConversationId: params.rootConversationId,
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
    return ready
  }

  const providers = createDurableMainProviders({
    getAgentDir: deps.getAgentDir,
    getModelsRuntime,
    emitLoginEvent: deps.emitLoginEvent,
    onError: (msg) => deps.log('warn', msg),
  })

  const views = createDurableMainViewManager({
    getHarness,
    sessionIndex: deps.sessionIndex,
    getActiveCwd: () => active?.cwd ?? null,
    metaForConversation,
  })

  const commandDeps = {
    getActive: () => active,
    getHarness,
    getModelsRuntime,
    getAgentDir: deps.getAgentDir,
    emitMessage: deps.emitSidecarMessage,
    log: deps.log,
    syncActiveSessionRow,
    openForkedConversation: (forkedId: number, rootConversationId: number, cwd: string) =>
      attachActiveConversation({
        conversationId: forkedId,
        rootConversationId,
        cwd,
        sessionId: `durable-${forkedId}`,
        startedAt: new Date().toISOString(),
      }),
    switchActiveBranch: async (nextId: number, rootConversationId: number, cwd: string) => {
      const ready = await attachActiveConversation({
        conversationId: nextId,
        rootConversationId,
        cwd,
        sessionId: `durable-${nextId}`,
        startedAt: new Date().toISOString(),
      })
      deps.emitSidecarMessage({ type: 'session_ready', payload: ready })
      return ready
    },
    reloadActive: async () => {
      if (!active) throw new Error('No active durable session to reload')
      ;(await getHarness()).clearCaches()
      return attachActiveConversation({ ...active })
    },
  }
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
      if (!active || closed) return false
      void dispatchDurableCommand(cmd, commandDeps).catch((error) => {
        deps.log(
          'error',
          `[durable] command ${cmd.type} failed: ${error instanceof Error ? error.message : String(error)}`
        )
      })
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
    async abortConversation(conversationId: number): Promise<void> {
      if (active?.conversationId === conversationId) {
        if (stopActiveEvents) await stopActiveEvents().catch(() => undefined)
        stopActiveEvents = null
        active = null
      }
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      if (harness?.hasConversation(conversationId))
        await harness.abort(conversationId).catch(() => undefined)
    },
    exportConversation: async (conversationId, targetPath) =>
      exportDurableConversationFile(
        conversationId,
        targetPath,
        await getHarness(),
        deps.sessionIndex,
        active?.cwd ?? null
      ),
    getSessionHistoryPage: views.getSessionHistoryPage,
    subscribeConversationView: views.subscribeConversationView,
    unsubscribeConversationView: views.unsubscribeConversationView,
    loadOlderEntries: views.loadOlderEntries,
    cleanupSender: views.cleanupSender,
    async close(): Promise<void> {
      closed = true
      attachGeneration += 1
      providers.cancelAllLogins()
      uiGate.cancelAll()
      await views.closeAll()
      if (stopActiveEvents) await stopActiveEvents().catch(() => undefined)
      stopActiveEvents = null
      active = null
      await Promise.allSettled([migrationsPromise, modelsRuntimePromise, credentialStorePromise])
      const harness = harnessPromise ? await harnessPromise.catch(() => null) : null
      harnessPromise = null
      await harness?.close().catch(() => undefined)
    },
  }
}
