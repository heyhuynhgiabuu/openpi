import type { Accessor } from 'solid-js'
import type { SendSubagentMessageResult } from '../../lib/ipc'

export function createSubagentActions(
  durableConversationId: Accessor<number | null>,
  setError: (err: string | null) => void
) {
  return {
    stopSubagent: async (selector: { name?: string; childConversationId?: number }) => {
      const parentId = durableConversationId()
      if (parentId === null) return
      const res = await window.openpi.stopSubagent({
        parentConversationId: parentId,
        ...selector,
      })
      if (!res.stopped) setError('Subagent could not be stopped or is no longer running.')
    },
    sendSubagentMessage: async (
      childConversationId: number,
      message: string,
      mode: 'steer' | 'followUp' = 'followUp'
    ): Promise<SendSubagentMessageResult> => {
      const parentId = durableConversationId()
      if (parentId === null) {
        return {
          sent: false,
          conversationId: childConversationId,
          mode,
          error: 'No active parent durable session.',
        }
      }
      return window.openpi.sendSubagentMessage({
        parentConversationId: parentId,
        childConversationId,
        message,
        mode,
      })
    },
  }
}
