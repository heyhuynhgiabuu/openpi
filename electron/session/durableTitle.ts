import { sanitizeSessionTitle } from '../../src/lib/sessionTitle'
import { truncate } from './sessionEntryUtils'

/**
 * Sidebar title for a durable conversation: an explicit name wins, then the first user
 * message (the same 70-character rule JSONL sessions use), then "Untitled session".
 */
export function durableSessionTitle(
  sessionName: string | null | undefined,
  activeName: string | null | undefined,
  firstUserText: string | null | undefined
): string {
  const sanitizedFirst = sanitizeSessionTitle(firstUserText)
  return (
    sessionName ||
    activeName ||
    (sanitizedFirst ? truncate(sanitizedFirst, 70) : '') ||
    'Untitled session'
  )
}
