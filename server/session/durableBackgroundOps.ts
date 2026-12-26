import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { createOpenPiSettingsStore } from '../services/settingsStore'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import {
  parseThinkingLevel,
  resolveModelThinkingLevel,
  resolveNewConversationModel,
} from './durableAuthSync'
import { ensureAuthorizedConversationOpen, syncDurableBackgroundSessionRow } from './durableOpen'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'

export class BackgroundOpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'BackgroundOpError'
    this.status = status
    this.code = code
  }
}

export interface BackgroundOpsDeps {
  getHarness: () => Promise<MultiDurableHarness>
  getModelsRuntime: () => Promise<OpenPiModelsRuntime>
  sessionIndex: SessionIndexStore
  getAgentDir: () => string
  admitConversation?: (conversationId: number) => Promise<boolean>
  onSessionIndexChanged?: () => void
  assertOpen: () => void
}

export interface CreateBackgroundConversationInput {
  cwd: string
  workspacePath?: string
  model?: { provider: string; modelId: string }
  thinkingLevel?: string
  executionBackend?: 'local' | 'gondolin'
}

export interface CreatedBackgroundConversation {
  conversationId: number
  sessionPath: string
  cwd: string
  model: { provider: string; modelId: string }
  thinkingLevel: ModelThinkingLevel | null
}

export interface SetBackgroundModelInput {
  conversationId: number
  provider: string
  modelId: string
  thinkingLevel?: string
}

export interface SetBackgroundModelResult {
  ok: true
  model: { provider: string; modelId: string }
  thinkingLevel: ModelThinkingLevel
}

function parseStrictThinkingLevel(
  supported: readonly ModelThinkingLevel[],
  raw: string
): ModelThinkingLevel {
  const parsed = parseThinkingLevel(raw)
  if (!parsed || !supported.includes(parsed)) {
    throw new BackgroundOpError(400, 'invalid_thinking_level', `Unsupported thinking level: ${raw}`)
  }
  return parsed
}

/**
 * Creates a brand-new durable conversation without touching desktop foreground
 * `active` state. Directly inserts the initial `sessions` index row because
 * `syncDurableBackgroundSessionRow` skips unauthorized/unindexed conversations.
 */
export async function createBackgroundConversation(
  deps: BackgroundOpsDeps,
  input: CreateBackgroundConversationInput
): Promise<CreatedBackgroundConversation> {
  deps.assertOpen()
  const [harness, runtime] = await Promise.all([deps.getHarness(), deps.getModelsRuntime()])
  const workspacePath = input.workspacePath ?? input.cwd
  const isRemote = isRemoteWorkspaceKey(workspacePath) || isRemoteWorkspaceKey(input.cwd)
  if (isRemote && input.executionBackend === 'gondolin') {
    throw new BackgroundOpError(
      400,
      'remote_gondolin_unsupported',
      'Gondolin micro-VM backend is not supported for remote SSH workspaces'
    )
  }
  const settings = createOpenPiSettingsStore({
    agentDir: deps.getAgentDir(),
    cwd: isRemote ? null : workspacePath,
    projectTrusted: isRemote ? false : deps.sessionIndex.isWorkspaceTrusted(workspacePath),
  })

  let modelRef: { provider: string; modelId: string }
  let thinkingLevel: ModelThinkingLevel | undefined
  if (input.model) {
    const found = runtime.models.getModel(input.model.provider, input.model.modelId)
    if (!found) {
      throw new BackgroundOpError(
        400,
        'unknown_model',
        `Unknown model: ${input.model.provider}/${input.model.modelId}`
      )
    }
    modelRef = { provider: found.provider, modelId: found.id }
    const supported = getSupportedThinkingLevels(found)
    if (input.thinkingLevel !== undefined) {
      thinkingLevel = parseStrictThinkingLevel(supported, input.thinkingLevel)
    } else {
      thinkingLevel = resolveModelThinkingLevel(found, settings)
    }
  } else {
    let resolved: Awaited<ReturnType<typeof resolveNewConversationModel>>
    try {
      resolved = await resolveNewConversationModel(runtime, settings, undefined, undefined)
    } catch (error) {
      throw new BackgroundOpError(
        400,
        'no_model_available',
        error instanceof Error ? error.message : 'No model configured'
      )
    }
    modelRef = resolved.modelRef
    if (input.thinkingLevel !== undefined) {
      const found = runtime.models.getModel(modelRef.provider, modelRef.modelId)
      if (!found) {
        throw new BackgroundOpError(
          400,
          'invalid_thinking_level',
          `Unsupported thinking level: ${input.thinkingLevel}`
        )
      }
      thinkingLevel = parseStrictThinkingLevel(
        getSupportedThinkingLevels(found),
        input.thinkingLevel
      )
    } else {
      thinkingLevel = resolved.thinkingLevel
    }
  }

  const createInput: Parameters<MultiDurableHarness['createConversation']>[0] = {
    cwd: input.cwd,
    model: modelRef,
  }
  if (thinkingLevel) createInput.thinkingLevel = thinkingLevel
  if (input.executionBackend) createInput.executionBackend = input.executionBackend
  const created = await harness.createConversation(createInput)
  const conversationId = created.conversationId
  const sessionPath = durableSessionPath(conversationId)
  const now = new Date().toISOString()
  await deps.sessionIndex.upsertDurableSession({
    path: sessionPath,
    sessionId: `durable-${conversationId}`,
    cwd: input.cwd,
    workspacePath,
    title: 'Untitled session',
    createdAt: now,
    updatedAt: now,
    durableConversationId: conversationId,
    rootConversationId: conversationId,
    parentSessionPath: null,
    lastModel: modelRef.modelId,
    messageCount: 0,
    firstMessage: '',
  })
  deps.onSessionIndexChanged?.()
  await deps.admitConversation?.(conversationId).catch(() => false)
  return {
    conversationId,
    sessionPath,
    cwd: input.cwd,
    model: modelRef,
    thinkingLevel: thinkingLevel ?? null,
  }
}

/**
 * Switches model/thinking level on a single authorized, non-archived, non-deleted
 * durable conversation without mutating global `settings.json`.
 */
export async function setBackgroundConversationModel(
  deps: BackgroundOpsDeps,
  input: SetBackgroundModelInput
): Promise<SetBackgroundModelResult> {
  deps.assertOpen()
  const sessionPath = durableSessionPath(input.conversationId)
  if (
    !deps.sessionIndex.isAuthorizedDurableSession(sessionPath) ||
    deps.sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
  ) {
    throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
  }
  const [harness, runtime] = await Promise.all([deps.getHarness(), deps.getModelsRuntime()])
  const opened = await ensureAuthorizedConversationOpen(
    input.conversationId,
    harness,
    deps.sessionIndex
  )
  if (!opened) {
    throw new BackgroundOpError(404, 'not_found', 'Conversation not found')
  }
  const model = runtime.models.getModel(input.provider, input.modelId)
  if (!model) {
    throw new BackgroundOpError(
      400,
      'unknown_model',
      `Unknown model: ${input.provider}/${input.modelId}`
    )
  }
  const supported = getSupportedThinkingLevels(model)
  let thinkingLevel: ModelThinkingLevel
  if (input.thinkingLevel !== undefined) {
    thinkingLevel = parseStrictThinkingLevel(supported, input.thinkingLevel)
  } else {
    const live = await harness.agentState(input.conversationId).catch(() => undefined)
    thinkingLevel = clampThinkingLevel(model, live?.thinkingLevel ?? 'off')
  }
  await harness.disableOrchestratorAndConfigure(input.conversationId, {
    model: { provider: model.provider, modelId: model.id },
    thinkingLevel,
  })
  await syncDurableBackgroundSessionRow(
    input.conversationId,
    harness,
    deps.sessionIndex,
    deps.onSessionIndexChanged
  )
  return {
    ok: true,
    model: { provider: model.provider, modelId: model.id },
    thinkingLevel,
  }
}
