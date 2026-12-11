/**
 * durableJsonlRow.ts — the `sessions` row for a JSONL file imported as a durable
 * conversation. Shared by the one-time migration and by opening a JSONL file,
 * so both record `imported_from_jsonl` (the key that stops a re-import).
 */
import fs from 'node:fs'
import { sanitizeSessionTitle } from '../../src/lib/sessionTitle'
import { durableSessionPath } from './durablePath'
import {
  conversationMessageCount,
  firstUserMessage,
  firstUserMessageRaw,
  latestModel,
  latestSessionName,
  type parseSessionFile,
} from './sessionEntries'
import { toIso, truncate } from './sessionEntryUtils'
import type { SessionIndexStore } from './sessionIndex'

export interface ImportedJsonlRow {
  filePath: string
  parsed: ReturnType<typeof parseSessionFile>
  conversationId: number
  cwd: string
}

export async function recordImportedJsonl(
  sessionIndex: SessionIndexStore,
  row: ImportedJsonlRow
): Promise<void> {
  const { filePath, parsed, conversationId, cwd } = row
  const header = parsed.header
  const stat = fs.statSync(filePath)
  const sanitizedFirst = sanitizeSessionTitle(firstUserMessageRaw(parsed.entries))
  const title =
    latestSessionName(parsed.entries) ||
    (sanitizedFirst ? truncate(sanitizedFirst, 70) : '') ||
    'Untitled session'
  const sessionId =
    typeof header?.id === 'string' && header.id.trim()
      ? header.id.trim()
      : `durable-${conversationId}`
  const createdAt =
    typeof header?.timestamp === 'string' && header.timestamp
      ? header.timestamp
      : toIso(stat.birthtime)

  await sessionIndex.upsertDurableSession({
    path: durableSessionPath(conversationId),
    sessionId,
    cwd,
    title,
    createdAt,
    updatedAt: toIso(stat.mtime),
    durableConversationId: conversationId,
    rootConversationId: conversationId,
    importedFromJsonl: filePath,
    lastModel: latestModel(parsed.entries),
    messageCount: conversationMessageCount(parsed.entries),
    firstMessage: firstUserMessage(parsed.entries),
  })
}
