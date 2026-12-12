import { sanitizeSessionTitle } from '../../src/lib/sessionTitle'
import { truncate } from './sessionEntryUtils'

export const UNTITLED_SESSION = 'Untitled session'

export interface DurableTitleSources {
  /** Latest explicit name in the conversation (a rename). */
  sessionName: string | null | undefined
  /** Name the session was opened with. */
  activeName: string | null | undefined
  /** Title already stored for this session. */
  storedTitle: string | null | undefined
  /** First user message in the current context; compaction can drop the real first one. */
  firstUserText: string | null | undefined
}

/**
 * Sidebar title for a durable conversation: an explicit name wins, then a title already
 * stored, then the first user message (the 70-character rule JSONL sessions use), then
 * "Untitled session". The stored title comes before the first message so compaction,
 * which drops older messages from the context, cannot retitle the session.
 */
export function durableSessionTitle(sources: DurableTitleSources): string {
  const stored = sources.storedTitle === UNTITLED_SESSION ? '' : sources.storedTitle
  const sanitizedFirst = sanitizeSessionTitle(sources.firstUserText)
  return (
    sources.sessionName ||
    sources.activeName ||
    stored ||
    (sanitizedFirst ? truncate(sanitizedFirst, 70) : '') ||
    UNTITLED_SESSION
  )
}
