import { existsSync, readFileSync } from 'node:fs'
import type { Credential, CredentialStore } from '@earendil-works/pi-ai'
import { z } from 'zod'
import { credentialSchema } from './credentialStore'

/**
 * Explicit one-way importer from legacy plaintext `~/.pi/agent/auth.json` into
 * `SafeStorageCredentialStore`. Never modifies or deletes `auth.json`.
 */

export const ROTATING_OAUTH_WARNING =
  'Importing OAuth refresh tokens into OpenPi safeStorage will invalidate CLI pi sessions on the first token refresh.'

export interface AuthImportCandidate {
  providerId: string
  type: Credential['type'] | 'unknown'
  status: 'importable' | 'already_stored' | 'invalid'
  rotatingOAuth: boolean
}

export interface AuthImportPreview {
  exists: boolean
  candidates: AuthImportCandidate[]
  warnings: string[]
}

export interface AuthImportResult {
  imported: string[]
  skipped: string[]
  warnings: string[]
}

const authFileSchema = z.record(z.string(), z.unknown())

function readAuthEntries(authPath: string): {
  exists: boolean
  entries: Map<string, Credential>
  invalidProviders: string[]
  warnings: string[]
} {
  const entries = new Map<string, Credential>()
  const invalidProviders: string[] = []
  const warnings: string[] = []
  if (!existsSync(authPath)) {
    return { exists: false, entries, invalidProviders, warnings }
  }
  let rawText: string
  try {
    rawText = readFileSync(authPath, 'utf-8')
  } catch {
    warnings.push('Failed to read auth.json')
    return { exists: true, entries, invalidProviders, warnings }
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch {
    // Never include JSON.parse SyntaxError.message: V8 embeds raw JSON excerpts that may contain secrets.
    warnings.push('Failed to parse auth.json: file is not valid JSON')
    return { exists: true, entries, invalidProviders, warnings }
  }
  const topLevel = authFileSchema.safeParse(raw)
  if (!topLevel.success) {
    warnings.push('auth.json root value must be a JSON object')
    return { exists: true, entries, invalidProviders, warnings }
  }
  for (const [providerId, value] of Object.entries(topLevel.data)) {
    const parsed = credentialSchema.safeParse(value)
    if (parsed.success) {
      entries.set(providerId, parsed.data)
    } else {
      invalidProviders.push(providerId)
      warnings.push(`Skipped invalid auth.json entry for provider "${providerId}"`)
    }
  }
  return { exists: true, entries, invalidProviders, warnings }
}

/** Preview which credentials in `auth.json` can be imported without mutating anything. */
export async function previewAuthJsonImport(options: {
  authPath: string
  store: CredentialStore
}): Promise<AuthImportPreview> {
  const { exists, entries, invalidProviders, warnings } = readAuthEntries(options.authPath)
  if (!exists) return { exists: false, candidates: [], warnings }

  const existingIds = new Set((await options.store.list()).map((info) => info.providerId))
  const candidates: AuthImportCandidate[] = []
  let hasOAuth = false

  for (const [providerId, cred] of entries) {
    const rotatingOAuth = cred.type === 'oauth'
    if (rotatingOAuth) hasOAuth = true
    candidates.push({
      providerId,
      type: cred.type,
      status: existingIds.has(providerId) ? 'already_stored' : 'importable',
      rotatingOAuth,
    })
  }
  for (const providerId of invalidProviders) {
    candidates.push({
      providerId,
      type: 'unknown',
      status: 'invalid',
      rotatingOAuth: false,
    })
  }
  if (hasOAuth) warnings.push(ROTATING_OAUTH_WARNING)
  candidates.sort((a, b) => a.providerId.localeCompare(b.providerId))
  return { exists: true, candidates, warnings }
}

/**
 * One-way import from `auth.json` into `SafeStorageCredentialStore`.
 * Preserves `auth.json` untouched on disk and skips already-stored providers unless `overwrite` is true.
 */
export async function executeAuthJsonImport(options: {
  authPath: string
  store: CredentialStore
  overwrite?: boolean
  providerIds?: readonly string[]
}): Promise<AuthImportResult> {
  const { exists, entries, warnings } = readAuthEntries(options.authPath)
  if (!exists) return { imported: [], skipped: [], warnings }

  const allowSet = options.providerIds ? new Set(options.providerIds) : undefined
  const imported: string[] = []
  const skipped: string[] = []
  let importedOAuth = false

  for (const [providerId, credential] of entries) {
    if (allowSet && !allowSet.has(providerId)) {
      skipped.push(providerId)
      continue
    }
    let wrote = false
    await options.store.modify(providerId, async (current) => {
      if (current !== undefined && options.overwrite !== true) {
        return undefined
      }
      wrote = true
      return credential
    })
    if (wrote) {
      imported.push(providerId)
      if (credential.type === 'oauth') importedOAuth = true
    } else {
      skipped.push(providerId)
    }
  }
  if (importedOAuth) warnings.push(ROTATING_OAUTH_WARNING)
  return { imported: imported.sort(), skipped: skipped.sort(), warnings }
}
