import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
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
}

export function createDurableConversationControl(deps: {
  getHarness: () => Promise<MultiDurableHarness>
  sessionIndex: SessionIndexStore
  authorizeSubagent?: (
    conversationId: number
  ) => Promise<{ rootConversationId: number; ownerTaskId: number; cwd: string } | null>
  admitConversation?: (conversationId: number) => Promise<boolean>
  assertOpen: () => void
}): DurableConversationControl {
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
  }
}
