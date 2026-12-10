import fs from 'node:fs'
import path from 'node:path'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { DurableModelRef } from '../pi/durable/types'
import {
  type AuthImportResult,
  executeAuthJsonImport,
  previewAuthJsonImport,
  ROTATING_OAUTH_WARNING,
} from '../services/credentials/authImport'
import {
  conversationMessageCount,
  firstUserMessage,
  latestModel,
  latestSessionName,
  parseSessionFile,
} from './sessionEntries'
import { toIso, truncate } from './sessionEntryUtils'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'

/**
 * Stage 3.3 one-time idempotent migrations in Electron Main:
 * 1. JSONL v3 sessions -> unified `openpi.sqlite` durable conversations (originals untouched).
 * 2. One-way `~/.pi/agent/auth.json` -> `SafeStorageCredentialStore` (originals untouched,
 *    fail-closed when OS encryption is unavailable, surfaces `ROTATING_OAUTH_WARNING`).
 */

export const JSONL_MIGRATION_PREF_KEY = 'durable.jsonl_migration_v1'
export const AUTH_IMPORT_PREF_KEY = 'durable.auth_json_import_v1'

export interface JsonlMigrationResult {
  alreadyDone: boolean
  imported: number
  skipped: number
  failed: number
}

export interface AuthMigrationResult {
  alreadyDone: boolean
  imported: string[]
  skipped: string[]
  warnings: string[]
}

function collectJsonlFiles(sessionsDir: string): string[] {
  const out: string[] = []
  if (!fs.existsSync(sessionsDir)) return out
  let subdirs: fs.Dirent[]
  try {
    subdirs = fs.readdirSync(sessionsDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of subdirs) {
    const full = path.join(sessionsDir, entry.name)
    if (entry.isDirectory()) {
      let files: fs.Dirent[]
      try {
        files = fs.readdirSync(full, { withFileTypes: true })
      } catch {
        continue
      }
      for (const file of files) {
        if (file.isFile() && file.name.endsWith('.jsonl')) {
          out.push(path.join(full, file.name))
        }
      }
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push(full)
    }
  }
  return out.sort()
}

export async function migrateJsonlSessionsOnce(options: {
  agentDir: string
  sessionIndex: SessionIndexStore
  multiHarness: MultiDurableHarness
  defaultModel: DurableModelRef
  log?: (level: 'info' | 'warn', message: string) => void
}): Promise<JsonlMigrationResult> {
  const { agentDir, sessionIndex, multiHarness, defaultModel, log } = options
  if (sessionIndex.getPref(JSONL_MIGRATION_PREF_KEY) === 'done') {
    return { alreadyDone: true, imported: 0, skipped: 0, failed: 0 }
  }

  const files = collectJsonlFiles(path.join(agentDir, 'sessions'))
  let imported = 0
  let skipped = 0
  let failed = 0

  for (const filePath of files) {
    try {
      const existingConvId = await sessionIndex.findDurableSessionByJsonl(filePath)
      if (existingConvId !== null) {
        skipped += 1
        continue
      }

      const parsed = parseSessionFile(filePath)
      const header = parsed.header
      const cwd = typeof header?.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : ''
      if (!header || !cwd) {
        skipped += 1
        continue
      }

      const { conversationId, importResult } = await multiHarness.importJsonlConversation({
        filePath,
        cwd,
        model: defaultModel,
      })
      if (importResult.invalid) {
        skipped += 1
        continue
      }

      const stat = fs.statSync(filePath)
      const firstMsg = firstUserMessage(parsed.entries)
      const sessionName = latestSessionName(parsed.entries)
      const title = sessionName || truncate(firstMsg, 70) || 'Untitled session'
      const sessionId =
        typeof header.id === 'string' && header.id.trim()
          ? header.id.trim()
          : `durable-${conversationId}`
      const createdAt =
        typeof header.timestamp === 'string' && header.timestamp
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
        firstMessage: firstMsg,
      })
      imported += 1
    } catch (error) {
      failed += 1
      log?.(
        'warn',
        `[migration] skipped JSONL session ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  if (failed === 0) {
    await sessionIndex.setPref(JSONL_MIGRATION_PREF_KEY, 'done')
  }
  if (imported > 0) {
    log?.(
      'info',
      `[migration] imported ${imported} legacy JSONL session(s) into unified openpi.sqlite (originals preserved)`
    )
  }
  return { alreadyDone: false, imported, skipped, failed }
}

export async function migrateAuthJsonOnce(options: {
  agentDir: string
  sessionIndex: SessionIndexStore
  credentialStore: CredentialStore
  safeStorageAvailable: boolean
  emitWarning?: (message: string) => void
}): Promise<AuthMigrationResult> {
  const { agentDir, sessionIndex, credentialStore, safeStorageAvailable, emitWarning } = options
  if (sessionIndex.getPref(AUTH_IMPORT_PREF_KEY) === 'done') {
    return { alreadyDone: true, imported: [], skipped: [], warnings: [] }
  }
  if (!safeStorageAvailable) {
    const warning =
      'OS credential encryption (safeStorage) is unavailable; deferring one-way auth.json import.'
    emitWarning?.(warning)
    return { alreadyDone: false, imported: [], skipped: [], warnings: [warning] }
  }

  const authPath = path.join(agentDir, 'auth.json')
  const result = await executeAuthJsonImport({ authPath, store: credentialStore })
  for (const warning of result.warnings) {
    emitWarning?.(warning)
  }
  if (result.warnings.includes(ROTATING_OAUTH_WARNING) && !emitWarning) {
    // Caller did not supply emitWarning; still preserved in returned warnings array.
  }
  await sessionIndex.setPref(AUTH_IMPORT_PREF_KEY, 'done')
  return {
    alreadyDone: false,
    imported: result.imported,
    skipped: result.skipped,
    warnings: result.warnings,
  }
}

/**
 * Syncs newly added non-rotating `api_key` credentials from `~/.pi/agent/auth.json` into
 * `SafeStorageCredentialStore` without overwriting stored entries or touching rotating OAuth tokens.
 */
export async function syncMissingApiKeysFromAuthJson(options: {
  agentDir: string
  credentialStore: CredentialStore
  safeStorageAvailable: boolean
  emitWarning?: (message: string) => void
}): Promise<AuthImportResult> {
  const { agentDir, credentialStore, safeStorageAvailable, emitWarning } = options
  if (!safeStorageAvailable) return { imported: [], skipped: [], warnings: [] }

  const authPath = path.join(agentDir, 'auth.json')
  const preview = await previewAuthJsonImport({ authPath, store: credentialStore })
  if (!preview.exists) return { imported: [], skipped: [], warnings: [] }

  const missingApiKeyIds = preview.candidates
    .filter((candidate) => candidate.status === 'importable' && candidate.type === 'api_key')
    .map((candidate) => candidate.providerId)

  if (missingApiKeyIds.length === 0) {
    return { imported: [], skipped: [], warnings: [] }
  }

  const result = await executeAuthJsonImport({
    authPath,
    store: credentialStore,
    overwrite: false,
    providerIds: missingApiKeyIds,
  })
  for (const warning of result.warnings) {
    if (warning !== ROTATING_OAUTH_WARNING) emitWarning?.(warning)
  }
  return result
}

/** Runs the one-time full auth.json migration followed by ongoing missing-API-key sync. */
export async function runStartupAuthSync(options: {
  agentDir: string
  sessionIndex: SessionIndexStore
  credentialStore: CredentialStore
  safeStorageAvailable: boolean
  emitWarning?: (message: string) => void
}): Promise<void> {
  try {
    await migrateAuthJsonOnce(options)
    await syncMissingApiKeysFromAuthJson({
      agentDir: options.agentDir,
      credentialStore: options.credentialStore,
      safeStorageAvailable: options.safeStorageAvailable,
      emitWarning: options.emitWarning,
    })
  } catch (error) {
    options.emitWarning?.(
      `startup auth sync failed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
