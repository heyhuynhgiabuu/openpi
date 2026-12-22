import { isUint8Array } from 'node:util/types'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { z } from 'zod'
import {
  parseWebSearchProvider,
  WEB_SEARCH_PROVIDER_PREF_KEY,
  WEB_SEARCH_SEARXNG_URL_PREF_KEY,
  type SaveWebSearchConfigRequest,
  type WebSearchProvider,
  type WebSearchStatus,
} from '../../src/lib/webToolsTypes'
import type { CredentialCipher } from './credentials/credentialStore'
import { isAllowedSearxngIp, validateSearxngUrl } from './webSearchUrl'
export { isAllowedSearxngIp, validateSearxngUrl }

/**
 * SQLite + `safeStorage`-encrypted BYOK configuration store for `openpi.web` `web_search`.
 *
 * Security invariants:
 * - `getStatus()` reads only prefs and `SELECT 1` existence, never decrypting `payload`.
 * - Existing encrypted rows fail closed if `cipher.isAvailable()` returns false.
 * - Writes are serialized on `writeChain`; plaintext API keys never leave main.
 */

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS web_search_credentials (
    provider TEXT PRIMARY KEY,
    payload BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  )
`

const binaryPayloadSchema = z.custom<Uint8Array | Buffer>(
  (value): value is Uint8Array | Buffer => Buffer.isBuffer(value) || isUint8Array(value)
)
const keyRowSchema = z.object({ payload: binaryPayloadSchema })

const PROVIDER_HOSTS: Readonly<Record<Exclude<WebSearchProvider, 'none' | 'searxng'>, string>> = {
  brave: 'api.search.brave.com',
  tavily: 'api.tavily.com',
  exa: 'api.exa.ai',
}

function hasInvalidApiKeyChar(key: string): boolean {
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return true
  }
  return false
}

export interface WebSearchPrefs {
  getPref: (key: string) => string | null
  setPref: (key: string, value: string | null) => void | Promise<void>
}

export interface WebSearchTarget {
  provider: Exclude<WebSearchProvider, 'none'>
  host: string
  port: number
}

export interface ResolvedWebSearchConfig extends WebSearchTarget {
  apiKey: string | null
  searxngUrl: string | null
}

function parseTargetFromSearxngUrl(rawUrl: string): {
  searxngUrl: string
  target: WebSearchTarget
} {
  const searxngUrl = validateSearxngUrl(rawUrl)
  const parsed = new URL(searxngUrl)
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
  return { searxngUrl, target: { provider: 'searxng', host, port } }
}

export class WebSearchStore {
  private readonly db: SqliteDatabase
  private readonly cipher: CredentialCipher
  private readonly prefs: WebSearchPrefs
  private writeChain: Promise<void> = Promise.resolve()

  private constructor(db: SqliteDatabase, cipher: CredentialCipher, prefs: WebSearchPrefs) {
    this.db = db
    this.cipher = cipher
    this.prefs = prefs
  }

  static async open(
    db: SqliteDatabase,
    cipher: CredentialCipher,
    prefs: WebSearchPrefs
  ): Promise<WebSearchStore> {
    await db.exec(CREATE_TABLE_SQL)
    return new WebSearchStore(db, cipher, prefs)
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn)
    this.writeChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async hasKeyRow(provider: WebSearchProvider): Promise<boolean> {
    if (provider === 'none') return false
    const row = await this.db.get(
      'SELECT 1 AS present FROM web_search_credentials WHERE provider = ?',
      provider
    )
    return row !== undefined
  }

  getActiveProviderTarget(): WebSearchTarget | null {
    const provider = parseWebSearchProvider(this.prefs.getPref(WEB_SEARCH_PROVIDER_PREF_KEY))
    if (provider === 'none') return null
    if (provider !== 'searxng') return { provider, host: PROVIDER_HOSTS[provider], port: 443 }
    const rawUrl = this.prefs.getPref(WEB_SEARCH_SEARXNG_URL_PREF_KEY)
    if (!rawUrl) return null
    try {
      return parseTargetFromSearxngUrl(rawUrl).target
    } catch {
      return null
    }
  }

  getActiveProviderHost(): string | null {
    return this.getActiveProviderTarget()?.host ?? null
  }

  async getStatus(): Promise<WebSearchStatus> {
    const provider = parseWebSearchProvider(this.prefs.getPref(WEB_SEARCH_PROVIDER_PREF_KEY))
    const searxngUrl = this.prefs.getPref(WEB_SEARCH_SEARXNG_URL_PREF_KEY) || null
    const [cipherAvailable, hasApiKey] = await Promise.all([
      this.cipher.isAvailable(),
      this.hasKeyRow(provider),
    ])
    let validSearxng = false
    if (provider === 'searxng' && searxngUrl) {
      try {
        validateSearxngUrl(searxngUrl)
        validSearxng = true
      } catch {
        validSearxng = false
      }
    }
    const configured =
      provider === 'none'
        ? false
        : provider === 'searxng'
          ? validSearxng && (!hasApiKey || cipherAvailable)
          : hasApiKey && cipherAvailable
    const status: WebSearchStatus = {
      provider,
      configured,
      hasApiKey,
      searxngUrl: provider === 'searxng' ? searxngUrl : null,
      cipherAvailable,
    }
    if (provider !== 'none' && hasApiKey && !cipherAvailable) {
      status.error = 'OS keychain encryption is unavailable; stored API key cannot be decrypted.'
    }
    return status
  }

  async isConfigured(): Promise<boolean> {
    return (await this.getStatus()).configured
  }

  saveConfig(input: SaveWebSearchConfigRequest): Promise<WebSearchStatus> {
    return this.enqueue(async () => {
      if (input.provider === 'none') {
        await this.clearLocked()
        return this.getStatus()
      }
      const trimmedKey = input.apiKey?.trim() ?? ''
      if (trimmedKey && hasInvalidApiKeyChar(trimmedKey)) {
        throw new Error(
          'API key must contain only printable ASCII characters (no control characters or newlines).'
        )
      }
      const existingHasKey = await this.hasKeyRow(input.provider)
      const keepExisting = input.keepExistingKey === true && trimmedKey.length === 0

      if (input.provider === 'searxng') {
        const normalizedUrl = validateSearxngUrl(input.searxngUrl ?? '')
        if (trimmedKey) {
          if (!(await this.cipher.isAvailable())) {
            throw new Error('OS keychain encryption is unavailable; cannot save API key.')
          }
          await this.storeKey(input.provider, trimmedKey)
        } else if (!keepExisting && existingHasKey) {
          await this.db.run('DELETE FROM web_search_credentials WHERE provider = ?', input.provider)
        }
        await this.prefs.setPref(WEB_SEARCH_SEARXNG_URL_PREF_KEY, normalizedUrl)
        await this.prefs.setPref(WEB_SEARCH_PROVIDER_PREF_KEY, input.provider)
        return this.getStatus()
      }

      if (!trimmedKey && !(keepExisting && existingHasKey)) {
        throw new Error(`API key is required for ${input.provider}.`)
      }
      if (trimmedKey) {
        if (!(await this.cipher.isAvailable())) {
          throw new Error('OS keychain encryption is unavailable; cannot save API key.')
        }
        await this.storeKey(input.provider, trimmedKey)
      }
      await this.prefs.setPref(WEB_SEARCH_PROVIDER_PREF_KEY, input.provider)
      await this.prefs.setPref(WEB_SEARCH_SEARXNG_URL_PREF_KEY, null)
      return this.getStatus()
    })
  }

  private async storeKey(
    provider: Exclude<WebSearchProvider, 'none'>,
    apiKey: string
  ): Promise<void> {
    const encrypted = await this.cipher.encrypt(apiKey)
    const blob = new Uint8Array(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength)
    await this.db.run(
      `INSERT INTO web_search_credentials (provider, payload, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      provider,
      blob,
      Date.now()
    )
  }

  private async clearLocked(): Promise<void> {
    await this.db.run('DELETE FROM web_search_credentials')
    await this.prefs.setPref(WEB_SEARCH_PROVIDER_PREF_KEY, null)
    await this.prefs.setPref(WEB_SEARCH_SEARXNG_URL_PREF_KEY, null)
  }

  clear(): Promise<WebSearchStatus> {
    return this.enqueue(async () => {
      await this.clearLocked()
      return this.getStatus()
    })
  }

  resolveActiveConfig(): Promise<ResolvedWebSearchConfig | null> {
    return this.enqueue(async () => {
      const provider = parseWebSearchProvider(this.prefs.getPref(WEB_SEARCH_PROVIDER_PREF_KEY))
      if (provider === 'none') return null
      const row = await this.db.get(
        'SELECT payload FROM web_search_credentials WHERE provider = ?',
        provider
      )
      let apiKey: string | null = null
      if (row !== undefined) {
        const parsedRow = keyRowSchema.safeParse(row)
        if (!parsedRow.success) throw new Error('Stored web search credential row is corrupted.')
        const buf = Buffer.isBuffer(parsedRow.data.payload)
          ? parsedRow.data.payload
          : Buffer.from(parsedRow.data.payload)
        // Fail closed when keychain encryption is unavailable for an existing stored row.
        apiKey = await this.cipher.decrypt(buf)
      }
      if (provider === 'searxng') {
        const rawUrl = this.prefs.getPref(WEB_SEARCH_SEARXNG_URL_PREF_KEY)
        if (!rawUrl) return null
        const { searxngUrl, target } = parseTargetFromSearxngUrl(rawUrl)
        return { ...target, apiKey, searxngUrl }
      }
      if (!apiKey) return null
      return { provider, host: PROVIDER_HOSTS[provider], port: 443, apiKey, searxngUrl: null }
    })
  }
}
