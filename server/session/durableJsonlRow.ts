/**
 * durableJsonlRow.ts — the `sessions` row for a JSONL file imported as a durable
 * conversation. Shared by the one-time migration and by opening a JSONL file,
 * so both record `imported_from_jsonl` (the key that stops a re-import).
 */
import fs from 'node:fs'
import { sanitizeSessionTitle } from '../../src/lib/sessionTitle'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { durableSessionPath } from './durablePath'
import {
  conversationMessageCount,
  firstUserMessage,
  firstUserMessageRaw,
  latestModel,
  latestSessionName,
  parseSessionFile,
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

export interface JsonlOpenInput {
  sessionFile: string
  cwd: string
  sessionIndex: SessionIndexStore
  harness: MultiDurableHarness
  chooseModel: () => Promise<{ modelRef: { provider: string; modelId: string } }>
}

export type JsonlSource =
  | { type: 'existing'; conversationId: number }
  | { type: 'imported'; conversationId: number }

/** Per source file: the lookup, import and row write of one open, so overlapping opens import once. */
const pendingByFile = new Map<string, Promise<JsonlSource>>()

export async function findOrImportJsonl(input: JsonlOpenInput): Promise<JsonlSource> {
  const { sessionFile } = input
  const previous = pendingByFile.get(sessionFile) ?? Promise.resolve(null)
  const run = previous.catch(() => null).then(() => lookupOrImport(input))
  pendingByFile.set(sessionFile, run)
  try {
    return await run
  } finally {
    if (pendingByFile.get(sessionFile) === run) pendingByFile.delete(sessionFile)
  }
}

async function lookupOrImport(input: JsonlOpenInput): Promise<JsonlSource> {
  const { sessionFile, cwd, sessionIndex, harness } = input
  const existing = await sessionIndex.findDurableSessionByJsonl(sessionFile)
  if (existing !== null) return { type: 'existing', conversationId: existing }
  const { modelRef } = await input.chooseModel()
  const imported = await harness.importJsonlConversation({
    filePath: sessionFile,
    cwd,
    model: modelRef,
  })
  // Like the migration, an invalid file is not recorded (a later open retries it).
  if (!imported.importResult.invalid) {
    await recordImportedJsonl(sessionIndex, {
      filePath: sessionFile,
      parsed: parseSessionFile(sessionFile),
      conversationId: imported.conversationId,
      cwd,
    })
  }
  return { type: 'imported', conversationId: imported.conversationId }
}
