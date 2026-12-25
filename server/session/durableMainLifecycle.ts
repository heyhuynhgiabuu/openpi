import path from 'node:path'
import type { SessionReady, SetOrchestrator } from '../../src/lib/ipc'
import type { PermissionMode } from '../../src/lib/permissionTypes'
import {
  readPolicyPreferences,
  SANDBOX_NETWORK_EGRESS_PREF_KEY,
  SANDBOX_STRICT_HOME_READS_PREF_KEY,
} from '../../src/lib/policyPreferences'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { openMultiDurableHarness } from '../pi/durable/multiHarness'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { DurableMcpOAuthHooks } from '../pi/durable/mcpTransport'
import type { RemotePlatform, SshConnectOptions } from '../pi/durable/remoteEnvManager'
import type { SafeStorageCredentialStore } from '../services/credentials/credentialStore'
import { SqliteModelsStore } from '../services/credentials/modelsCacheStore'
import { createOpenPiModels, type OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import type { EgressProxyHandle } from '../services/egressProxy'
import type { ArtifactStore } from '../services/artifactStore'
import type { PermissionStore } from '../services/permissionStore'
import type { SessionSearchIndex } from './sessionSearchIndex'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import type { UnifiedDatabase } from '../services/unifiedDb'
import type { WebSearchStore } from '../services/webSearchStore'
import { createDurableWebToolsWiring } from '../pi/durable/webTools'
import { durableSessionPath, parseDurableSessionPath } from './durablePath'
import { listInactiveDurableConversationIds } from './durableSessionQueries'
import type { ActiveDurableContext } from './durableMainCommands'
import type { MainExtensionUiGate } from './durableMainUiGate'
import { DURABLE_REVIEW_TIMEOUT_MS } from './durableMainUiGate'
import type { ConversationViewMeta } from '../pi/durable/viewProjector'
import { resolveNewConversationModel } from './durableAuthSync'
import { resolveOrchestratorSpecs } from './durableMainModelCommands'
import { findOrImportJsonl } from './durableJsonlRow'
import { migrateJsonlSessionsOnce } from './durableMigration'
import { openConversationWithBranches } from './durableOpen'
import { authorizeDurableSubagent } from './durableSubagentAuth'
import type { SessionIndexStore } from './sessionIndex'
import { type AttachConversationParams, syncDurableSessionRow } from './durableSessionSync'

export { type AttachConversationParams, syncDurableSessionRow }

export async function openMainModelsRuntime(deps: {
  unifiedDb: UnifiedDatabase
  credentials: SafeStorageCredentialStore
  getAgentDir: () => string
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): Promise<OpenPiModelsRuntime> {
  const modelsStore = await SqliteModelsStore.open(deps.unifiedDb.db)
  return createOpenPiModels({
    credentials: deps.credentials,
    modelsStore,
    modelsJsonPath: path.join(deps.getAgentDir(), 'models.json'),
    onDiagnostic: (diag) => deps.log(diag.type === 'info' ? 'info' : 'warn', diag.message),
  })
}

export async function openMainMultiHarness(deps: {
  unifiedDb: UnifiedDatabase
  sessionIndex: SessionIndexStore
  permissionStore?: PermissionStore
  resolveConversationReadOnlyDirs?: (cid: number, rootId?: number) => readonly string[]
  sessionSearchIndex?: SessionSearchIndex
  isAuthorizedSessionSearchConversation?: (conversationId: number) => boolean | Promise<boolean>
  isGateConversationAllowed?: (conversationId: number) => boolean | Promise<boolean>
  artifactStore?: ArtifactStore
  egressProxy?: EgressProxyHandle
  webSearchStore?: WebSearchStore
  getAgentDir: () => string
  runtime: OpenPiModelsRuntime
  uiGate: MainExtensionUiGate
  mcpOAuth?: DurableMcpOAuthHooks
  resolveSshTarget?: (targetId: string) => Promise<SshConnectOptions | null>
  resolveRemoteBinary?: (
    remote: Pick<RemotePlatform, 'platform' | 'arch'>,
    defaultPackagedPath: string
  ) => string
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): Promise<MultiDurableHarness> {
  const initialWorkspacePath = await deps.sessionIndex.getLastWorkspace().catch(() => null)
  return openMultiDurableHarness({
    storage: deps.unifiedDb.storage,
    models: deps.runtime.models,
    userAgentDir: deps.getAgentDir(),
    initialWorkspacePath,
    permissionStore: deps.permissionStore,
    resolveConversationReadOnlyDirs: deps.resolveConversationReadOnlyDirs,
    sessionSearch: deps.sessionSearchIndex
      ? {
          searchIndex: deps.sessionSearchIndex,
          getWorkspacePath: (id) =>
            deps.sessionIndex.getDurableWorkspacePath(durableSessionPath(id)),
          isAuthorizedConversation:
            deps.isAuthorizedSessionSearchConversation ??
            ((id) =>
              deps.sessionIndex.isAuthorizedDurableSession(durableSessionPath(id)) &&
              !deps.sessionIndex.isDurableSessionArchivedOrDeleted(durableSessionPath(id))),
        }
      : undefined,
    artifactStore: deps.artifactStore,
    egressProxy: deps.egressProxy,
    isStrictHomeReadsEnabled: () =>
      readPolicyPreferences((k) => deps.sessionIndex.getPref(k)).sandboxStrictHomeReads,
    mcpOAuth: deps.mcpOAuth,
    listInactiveConversationIds: () =>
      listInactiveDurableConversationIds(deps.sessionIndex.database),
    isWorkspaceTrusted: (cwd) => deps.sessionIndex.isWorkspaceTrusted(cwd),
    resolveSshTarget: deps.resolveSshTarget,
    resolveRemoteBinary: deps.resolveRemoteBinary,
    policy: { ask: deps.uiGate.ask, timeoutMs: DURABLE_REVIEW_TIMEOUT_MS },
    review: {
      enabled: false,
      isEnabled: () => readPolicyPreferences((k) => deps.sessionIndex.getPref(k)).preApplyReview,
      ask: deps.uiGate.ask,
      timeoutMs: DURABLE_REVIEW_TIMEOUT_MS,
    },
    webTools: createDurableWebToolsWiring({
      webSearchStore: deps.webSearchStore,
      permissionStore: deps.permissionStore,
      isSandboxNetworkEgressEnabled: () =>
        deps.sessionIndex.getPref(SANDBOX_NETWORK_EGRESS_PREF_KEY) === 'true',
    }),
    onUiGateOpened: (gate) => deps.uiGate.onDurableGateOpened(gate),
    onUiGateClosed: (gate) => deps.uiGate.onDurableGateClosed(gate),
    isGateConversationAllowed: deps.isGateConversationAllowed,
    onReport: (r) =>
      deps.log(
        r.kind === 'task_interrupted' ? 'warn' : 'error',
        `[durable] ${r.kind}: ${r.error instanceof Error ? r.error.message : String(r.error)}`
      ),
  })
}

export function metaForDurableConversation(
  conversationId: number,
  active: ActiveDurableContext | null,
  sessionIndex: SessionIndexStore
): ConversationViewMeta {
  if (active && active.conversationId === conversationId) {
    const m = active.model
    return {
      sessionId: active.sessionId,
      sessionName: active.sessionName,
      cwd: active.cwd,
      model: m
        ? {
            provider: m.provider,
            modelId: m.id,
            name: m.name,
            reasoning: m.reasoning,
            contextWindow: m.contextWindow,
          }
        : null,
      thinkingLevel: active.thinkingLevel,
    }
  }
  return {
    sessionId: `durable-${conversationId}`,
    sessionName: sessionIndex.getSessionTitle(durableSessionPath(conversationId)),
    cwd: '',
    model: null,
    thinkingLevel: null,
  }
}

export async function exportDurableConversationFile(
  conversationId: number,
  targetPath: string,
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore,
  fallbackCwd: string | null
): Promise<void> {
  const { cwd } = await openConversationWithBranches(
    conversationId,
    harness,
    sessionIndex,
    fallbackCwd
  )
  await harness.exportSession(conversationId, targetPath, {
    sessionId: `durable-${conversationId}`,
    cwd,
    startedAt: new Date().toISOString(),
  })
}

export async function runDurableStartupMigrations(deps: {
  getAgentDir: () => string
  sessionIndex: SessionIndexStore
  getModelsRuntime: () => Promise<OpenPiModelsRuntime>
  getHarness: () => Promise<MultiDurableHarness>
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): Promise<void> {
  try {
    const runtime = await deps.getModelsRuntime()
    const settings = createOpenPiSettingsStore({ agentDir: deps.getAgentDir() })
    const chosen = await runtime.chooseModel(settings)
    const fallbackModel = chosen
      ? { provider: chosen.provider, modelId: chosen.modelId }
      : { provider: 'anthropic', modelId: 'claude-sonnet-4-20250514' }
    await migrateJsonlSessionsOnce({
      agentDir: deps.getAgentDir(),
      sessionIndex: deps.sessionIndex,
      multiHarness: await deps.getHarness(),
      defaultModel: fallbackModel,
      log: deps.log,
    })
  } catch (error) {
    deps.log(
      'warn',
      `[migration] startup error: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export async function resolveAndAttachDurableSession(deps: {
  cwd: string
  workspacePath?: string
  sessionFile?: string
  initialModel?: { provider: string; modelId: string }
  initialThinkingLevel?: string
  initialOrchestrator?: SetOrchestrator
  pendingPermissionMode?: PermissionMode | null
  agentDir: string
  sessionIndex: SessionIndexStore
  harness: MultiDurableHarness
  runtime: OpenPiModelsRuntime
  attach: (params: AttachConversationParams) => Promise<SessionReady>
}): Promise<SessionReady> {
  const { cwd, workspacePath, sessionFile, agentDir, sessionIndex, harness, runtime, attach } = deps
  const remote = isRemoteWorkspaceKey(cwd)
  const settings = createOpenPiSettingsStore({
    agentDir,
    cwd: remote ? undefined : cwd,
    projectTrusted: remote ? false : sessionIndex.isWorkspaceTrusted(cwd),
  })
  // Only a new or imported conversation needs a model; reopening history must work signed out.
  const chooseModel = () =>
    resolveNewConversationModel(runtime, settings, deps.initialModel, deps.initialThinkingLevel)

  const attachDurable = (
    conversationId: number,
    rootConversationId: number,
    targetCwd: string,
    extra?: { ownerTaskId?: number | null; workspacePath?: string }
  ): Promise<SessionReady> =>
    attach({
      conversationId,
      rootConversationId,
      cwd: targetCwd,
      ...extra,
      sessionId: `durable-${conversationId}`,
      startedAt: new Date().toISOString(),
    })

  const openExisting = async (conversationId: number): Promise<SessionReady> => {
    const sessionPath = durableSessionPath(conversationId)
    if (!sessionIndex.isAuthorizedDurableSession(sessionPath)) {
      const subagent = await authorizeDurableSubagent(conversationId, harness, sessionIndex, cwd)
      if (!subagent) throw new Error(`Unauthorized or unknown durable session: ${sessionPath}`)
      await harness.openConversation({ conversationId, cwd: subagent.cwd })
      return attachDurable(conversationId, subagent.rootConversationId, subagent.cwd, {
        ownerTaskId: subagent.ownerTaskId,
      })
    }
    const rootId = sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
    const branchConversationIds = await sessionIndex.listDurableBranchIds(rootId)
    await harness.openConversation({ conversationId, cwd, branchConversationIds })
    return attachDurable(conversationId, rootId, cwd, { ownerTaskId: null, workspacePath })
  }

  if (sessionFile) {
    const durableId = parseDurableSessionPath(sessionFile)
    if (durableId !== null) return openExisting(durableId)
    const source = await findOrImportJsonl({ sessionFile, cwd, sessionIndex, harness, chooseModel })
    if (source.type === 'existing') return openExisting(source.conversationId)
    return attachDurable(source.conversationId, source.conversationId, cwd)
  }

  const { modelRef, thinkingLevel } = await chooseModel()
  const created = await harness.createConversation(
    thinkingLevel ? { cwd, model: modelRef, thinkingLevel } : { cwd, model: modelRef }
  )
  if (deps.initialOrchestrator?.enabled) {
    const resolved = await resolveOrchestratorSpecs({
      runtime,
      settings,
      fallbackModel: modelRef,
      cmd: deps.initialOrchestrator,
    })
    await harness.setOrchestrator(created.conversationId, {
      enabled: true,
      planner: resolved.planner,
      executor: resolved.executor,
      reviewCadence: resolved.reviewCadence,
    })
  }
  if (deps.pendingPermissionMode) {
    await harness.setConversationPermissionMode(created.conversationId, deps.pendingPermissionMode)
  }
  return attachDurable(created.conversationId, created.conversationId, cwd, { workspacePath })
}
