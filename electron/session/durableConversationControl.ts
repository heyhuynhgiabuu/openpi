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
import { durableSessionPath } from './durablePath'
import { ensureAuthorizedConversationOpen } from './durableOpen'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableConversationControl {
  isConversationAuthorized(conversationId: number): Promise<boolean>
  submitConversationInput(
    conversationId: number,
    mode: 'prompt' | 'steer' | 'follow_up',
    text: string,
    requestId: string
  ): Promise<{ ok: true }>
  createBackgroundConversation(
    input: CreateBackgroundConversationInput
  ): Promise<CreatedBackgroundConversation>
  setBackgroundConversationModel(input: SetBackgroundModelInput): Promise<SetBackgroundModelResult>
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
  return {
    async isConversationAuthorized(conversationId: number): Promise<boolean> {
      const sessionPath = durableSessionPath(conversationId)
      if (deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) return true
      return Boolean(await deps.authorizeSubagent?.(conversationId).catch(() => null))
    },

    async submitConversationInput(
      conversationId: number,
      mode: 'prompt' | 'steer' | 'follow_up',
      text: string,
      requestId: string
    ): Promise<{ ok: true }> {
      deps.assertOpen()
      const sessionPath = durableSessionPath(conversationId)
      if (!deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) {
        throw new Error(`Unauthorized or unknown durable session: ${sessionPath}`)
      }
      const harness = await deps.getHarness()
      const opened = await ensureAuthorizedConversationOpen(
        conversationId,
        harness,
        deps.sessionIndex
      )
      if (!opened) {
        throw new Error(`Failed to open durable session: ${sessionPath}`)
      }
      await deps.admitConversation?.(conversationId).catch(() => false)
      if (mode === 'prompt') {
        const { settled } = await harness.submitPrompt(conversationId, text, requestId)
        void settled.catch(() => undefined)
        return { ok: true }
      }
      const queueMode = mode === 'steer' ? 'steer' : 'followUp'
      await harness.queue(conversationId, text, queueMode, undefined, requestId)
      return { ok: true }
    },

    createBackgroundConversation(input) {
      return createBackgroundConversation(requireBackgroundDeps(), input)
    },

    setBackgroundConversationModel(input) {
      return setBackgroundConversationModel(requireBackgroundDeps(), input)
    },
  }
}
