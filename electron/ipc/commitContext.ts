import { parseDurableSessionPath } from '../session/durablePath'
import * as sessionHost from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'

/** Recent assistant context for commit-message generation; unavailable history is non-fatal. */
export async function getCommitAgentContext(
  sessionIndex: SessionIndexStore | null
): Promise<string | undefined> {
  const sessionFile = sessionHost.getSessionState()?.sessionFile
  if (!sessionFile) return undefined
  try {
    const durableId = parseDurableSessionPath(sessionFile)
    const page =
      durableId !== null
        ? await sessionHost.getDurableMainHost()?.getSessionHistoryPage(durableId, { limit: 10 })
        : sessionIndex
          ? await sessionIndex.getSessionMessages(sessionFile, { limit: 10 })
          : undefined
    if (!page) return undefined
    for (let index = page.messages.length - 1; index >= 0; index--) {
      const message = page.messages[index]
      if (message?.role === 'assistant' && message.text) return message.text
    }
  } catch {
    // non-fatal — session messages may not be available
  }
  return undefined
}
