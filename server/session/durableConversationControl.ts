import type {
  ConversationPermissionState,
  PermissionMode,
  PromptImage,
  SessionReady,
  SetOrchestrator,
  SlashCommandItem,
} from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import {
  createBackgroundConversation,
  setBackgroundConversationModel,
  type CreateBackgroundConversationInput,
  type CreatedBackgroundConversation,
  type SetBackgroundModelInput,
  type SetBackgroundModelResult,
} from './durableBackgroundOps'
import {
  createStatelessConversationOps,
  ensureReadableConversationOpen,
} from './durableConversationOps'
import type { SessionIndexStore } from './sessionIndex'
import { durableSessionPath } from './durablePath'

export interface DurableConversationControl {
  isConversationAuthorized(conversationId: number): Promise<boolean>
  submitConversationInput(
    conversationId: number,
    mode: 'prompt' | 'steer' | 'follow_up',
    text: string,
    requestId: string,
    images?: PromptImage[]
  ): Promise<{ ok: true }>
  createBackgroundConversation(
    input: CreateBackgroundConversationInput
  ): Promise<CreatedBackgroundConversation>
  setBackgroundConversationModel(input: SetBackgroundModelInput): Promise<SetBackgroundModelResult>
  subscribeConversationEventsListener(
    conversationId: number,
    listener: (event: Record<string, unknown>) => void
  ): Promise<(() => Promise<void>) | null>
  openConversationMeta(conversationId: number): Promise<SessionReady>
  setConversationThinking(
    conversationId: number,
    level: string
  ): Promise<{ ok: true; thinkingLevel: string }>
  setConversationOrchestrator(conversationId: number, input: SetOrchestrator): Promise<{ ok: true }>
  renameConversation(conversationId: number, name: string): Promise<{ ok: true }>
  compactConversation(conversationId: number, instructions?: string): Promise<{ ok: true }>
  getConversationStats(conversationId: number): Promise<Record<string, unknown>>
  forkConversation(conversationId: number, entryId?: string): Promise<SessionReady>
  navigateConversationTree(
    conversationId: number,
    entryId: string
  ): Promise<{
    cancelled: boolean
    leafId: string | null
    activeConversationId: number
    editorText?: string
  }>
  getConversationPermissionById(conversationId: number): Promise<ConversationPermissionState>
  setConversationPermissionModeById(
    conversationId: number,
    mode: PermissionMode | null
  ): Promise<ConversationPermissionState>
  listSlashCommands(cwd?: string): Promise<SlashCommandItem[]>
}

export function createDurableConversationControl(deps: {
  getHarness: () => Promise<MultiDurableHarness>
  getModelsRuntime?: () => Promise<OpenPiModelsRuntime>
  getAgentDir?: () => string
  sessionIndex: SessionIndexStore
  authorizeSubagent?: (
    conversationId: number
  ) => Promise<{ rootConversationId: number; ownerTaskId: number; cwd: string } | null>
  admitConversation?: (conversationId: number) => Promise<boolean>
  onSessionIndexChanged?: () => void
  assertOpen: () => void
}): DurableConversationControl {
  const requireBackgroundDeps = () => {
    if (!deps.getModelsRuntime || !deps.getAgentDir) {
      throw new Error('Background conversation model operations are not configured')
    }
    return {
      getHarness: deps.getHarness,
      getModelsRuntime: deps.getModelsRuntime,
      getAgentDir: deps.getAgentDir,
      sessionIndex: deps.sessionIndex,
      admitConversation: deps.admitConversation,
      onSessionIndexChanged: deps.onSessionIndexChanged,
      assertOpen: deps.assertOpen,
    }
  }
  const statelessOps = createStatelessConversationOps(deps)
  return {
    async isConversationAuthorized(conversationId: number): Promise<boolean> {
      const sessionPath = durableSessionPath(conversationId)
      if (deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) return true
      return Boolean(await deps.authorizeSubagent?.(conversationId).catch(() => null))
    },

    submitConversationInput(conversationId, mode, text, requestId, images) {
      return statelessOps.submitConversationWithOptions(
        conversationId,
        mode,
        text,
        requestId,
        images
      )
    },

    createBackgroundConversation(input) {
      return createBackgroundConversation(requireBackgroundDeps(), input)
    },

    setBackgroundConversationModel(input) {
      return setBackgroundConversationModel(requireBackgroundDeps(), input)
    },

    async subscribeConversationEventsListener(conversationId, listener) {
      deps.assertOpen()
      const target = await ensureReadableConversationOpen(deps, conversationId).catch(() => null)
      if (!target) return null
      return target.harness.subscribeEvents(conversationId, listener)
    },

    openConversationMeta: statelessOps.openConversationMeta,
    setConversationThinking: statelessOps.setConversationThinking,
    setConversationOrchestrator: statelessOps.setConversationOrchestrator,
    renameConversation: statelessOps.renameConversation,
    compactConversation: statelessOps.compactConversation,
    getConversationStats: statelessOps.getConversationStats,
    forkConversation: statelessOps.forkConversation,
    navigateConversationTree: statelessOps.navigateConversationTree,
    getConversationPermissionById: statelessOps.getConversationPermissionById,
    setConversationPermissionModeById: statelessOps.setConversationPermissionModeById,
    listSlashCommands: statelessOps.listSlashCommands,
  }
}
