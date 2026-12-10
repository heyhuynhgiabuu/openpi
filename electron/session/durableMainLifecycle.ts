import path from 'node:path'
import { safeStorage } from 'electron'
import type { SessionReady } from '../../src/lib/ipc'
import { readPolicyPreferences } from '../../src/lib/policyPreferences'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { openMultiDurableHarness } from '../pi/durable/multiHarness'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { RemotePlatform, SshConnectOptions } from '../pi/durable/remoteEnvManager'
import type { SafeStorageCredentialStore } from '../services/credentials/credentialStore'
import { SqliteModelsStore } from '../services/credentials/modelsCacheStore'
import { createOpenPiModels, type OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import type { UnifiedDatabase } from '../services/unifiedDb'
import { durableSessionPath, parseDurableSessionPath } from './durablePath'
import type { ActiveDurableContext } from './durableMainCommands'
import type { MainExtensionUiGate } from './durableMainUiGate'
import { DURABLE_REVIEW_TIMEOUT_MS } from './durableMainUiGate'
import type { ConversationViewMeta } from '../pi/durable/viewProjector'
import {
  parseThinkingLevel,
  resolveInitialModelChoice,
  resolveModelThinkingLevel,
} from './durableAuthSync'
import { migrateJsonlSessionsOnce } from './durableMigration'
import { authorizeDurableSubagent } from './durableSubagentAuth'
import type { SessionIndexStore } from './sessionIndex'
import { getSessionWorktree } from './worktreeStore'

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

export function openMainMultiHarness(deps: {
  unifiedDb: UnifiedDatabase
  sessionIndex: SessionIndexStore
  getAgentDir: () => string
  runtime: OpenPiModelsRuntime
  uiGate: MainExtensionUiGate
  resolveSshTarget?: (targetId: string) => Promise<SshConnectOptions | null>
  resolveRemoteBinary?: (
    remote: Pick<RemotePlatform, 'platform' | 'arch'>,
    defaultPackagedPath: string
  ) => string
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}): Promise<MultiDurableHarness> {
  return openMultiDurableHarness({
    storage: deps.unifiedDb.storage,
    models: deps.runtime.models,
    userAgentDir: deps.getAgentDir(),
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
    onReport: (r) => {
      const msg = r.error instanceof Error ? r.error.message : String(r.error)
      deps.log(r.kind === 'task_interrupted' ? 'warn' : 'error', `[durable] ${r.kind}: ${msg}`)
    },
  })
}

export interface AttachConversationParams {
  conversationId: number
  rootConversationId: number
  ownerTaskId?: number | null
  cwd: string
  workspacePath?: string
  sessionId: string
  startedAt: string
}

export function metaForDurableConversation(
  conversationId: number,
  active: ActiveDurableContext | null,
  sessionIndex: SessionIndexStore
): ConversationViewMeta {
  if (active && active.conversationId === conversationId) {
    return {
      sessionId: active.sessionId,
      sessionName: active.sessionName,
      cwd: active.cwd,
      model: active.model
        ? {
            provider: active.model.provider,
            modelId: active.model.id,
            name: active.model.name,
            reasoning: active.model.reasoning,
            contextWindow: active.model.contextWindow,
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

export async function syncDurableSessionRow(
  active: ActiveDurableContext | null,
  getHarness: () => Promise<MultiDurableHarness>,
  sessionIndex: SessionIndexStore
): Promise<void> {
  // Invariant #4: never insert task-owned subagent children into `sessions`.
  if (!active || active.ownerTaskId !== null) return
  const harness = await getHarness()
  const stats = await harness.stats(active.conversationId)
  const sessionPath = durableSessionPath(active.conversationId)
  const wt = active.workspacePath
    ? null
    : await getSessionWorktree(sessionIndex.database, sessionPath)
  await sessionIndex.upsertDurableSession({
    path: sessionPath,
    sessionId: active.sessionId,
    cwd: active.cwd,
    workspacePath: active.workspacePath ?? wt?.rootCwd ?? active.cwd,
    title: stats.sessionName || active.sessionName || 'Untitled session',
    createdAt: active.startedAt,
    updatedAt: new Date().toISOString(),
    durableConversationId: active.conversationId,
    rootConversationId: active.rootConversationId,
    lastModel: active.model?.id ?? '',
    messageCount: stats.messageCount,
  })
}

export async function openConversationWithBranches(
  conversationId: number,
  harness: MultiDurableHarness,
  sessionIndex: SessionIndexStore,
  fallbackCwd: string | null
): Promise<{ cwd: string; rootConversationId: number }> {
  const sessionPath = durableSessionPath(conversationId)
  const cwd = (await sessionIndex.getSessionWorkspace(sessionPath)) ?? fallbackCwd ?? process.cwd()
  const rootConversationId =
    sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
  const branchConversationIds = await sessionIndex.listDurableBranchIds(rootConversationId)
  await harness.openConversation({ conversationId, cwd, branchConversationIds })
  return { cwd, rootConversationId }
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
    const harness = await deps.getHarness()
    await migrateJsonlSessionsOnce({
      agentDir: deps.getAgentDir(),
      sessionIndex: deps.sessionIndex,
      multiHarness: harness,
      defaultModel: fallbackModel,
      log: (level, text) => deps.log(level, text),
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
  const choice = await resolveInitialModelChoice(runtime, settings, deps.initialModel)
  const resolved = runtime.models.getModel(choice.provider, choice.modelId)
  const thinkingLevel = resolved
    ? resolveModelThinkingLevel(resolved, settings, deps.initialThinkingLevel)
    : parseThinkingLevel(deps.initialThinkingLevel ?? settings.getDefaultThinkingLevel())

  const openExisting = async (conversationId: number): Promise<SessionReady> => {
    const sessionPath = durableSessionPath(conversationId)
    if (!sessionIndex.isAuthorizedDurableSession(sessionPath)) {
      const subagent = await authorizeDurableSubagent(conversationId, harness, sessionIndex, cwd)
      if (!subagent) {
        throw new Error(`Unauthorized or unknown durable session: ${sessionPath}`)
      }
      await harness.openConversation({ conversationId, cwd: subagent.cwd })
      return attach({
        conversationId,
        rootConversationId: subagent.rootConversationId,
        ownerTaskId: subagent.ownerTaskId,
        cwd: subagent.cwd,
        sessionId: `durable-${conversationId}`,
        startedAt: new Date().toISOString(),
      })
    }
    const rootConversationId =
      sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
    const branchConversationIds = await sessionIndex.listDurableBranchIds(rootConversationId)
    await harness.openConversation({ conversationId, cwd, branchConversationIds })
    return attach({
      conversationId,
      rootConversationId,
      ownerTaskId: null,
      cwd,
      workspacePath,
      sessionId: `durable-${conversationId}`,
      startedAt: new Date().toISOString(),
    })
  }

  if (sessionFile) {
    const durableId = parseDurableSessionPath(sessionFile)
    if (durableId !== null) return openExisting(durableId)
    const alreadyImported = await sessionIndex.findDurableSessionByJsonl(sessionFile)
    if (alreadyImported !== null) return openExisting(alreadyImported)
    const imported = await harness.importJsonlConversation({
      filePath: sessionFile,
      cwd,
      model: { provider: choice.provider, modelId: choice.modelId },
    })
    return attach({
      conversationId: imported.conversationId,
      rootConversationId: imported.conversationId,
      cwd,
      sessionId: `durable-${imported.conversationId}`,
      startedAt: new Date().toISOString(),
    })
  }

  const modelRef = { provider: choice.provider, modelId: choice.modelId }
  const created = await harness.createConversation(
    thinkingLevel ? { cwd, model: modelRef, thinkingLevel } : { cwd, model: modelRef }
  )
  return attach({
    conversationId: created.conversationId,
    rootConversationId: created.conversationId,
    cwd,
    workspacePath,
    sessionId: `durable-${created.conversationId}`,
    startedAt: new Date().toISOString(),
  })
}
