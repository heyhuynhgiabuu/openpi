import { isUint8Array } from 'node:util/types'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { McpOAuthServerStore, McpOAuthState } from '@earendil-works/pi-mcp/oauth'
import { z } from 'zod'
import type { CredentialCipher } from './credentials/credentialStore'
import { canonicalMcpServerUrl } from './mcpOAuthUrl'

/**
 * SQLite + `safeStorage`-encrypted OAuth state store for `@earendil-works/pi-mcp/oauth`.
 *
 * Security & concurrency invariants:
 * - Non-OAuth HTTP servers with no stored row return `undefined` BEFORE checking `cipher.isAvailable()`.
 * - Existing encrypted rows fail closed if `cipher.isAvailable()` is false (never silently dropped).
 * - `listServerAuthMeta()` reads only non-secret metadata columns and never decrypts `payload`.
 * - `withRefreshLock()` serializes token refreshes and `clearServer()` per canonical server URL;
 *   `load()` and `save()` never acquire the lock themselves (pi-mcp calls them inside `withRefreshLock`).
 */

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS mcp_oauth_state (
    server_key TEXT PRIMARY KEY,
    server_url TEXT NOT NULL,
    has_tokens INTEGER NOT NULL DEFAULT 0,
    tokens_expire_at INTEGER,
    payload BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  )
`

const binaryPayloadSchema = z.custom<Uint8Array | Buffer>(
  (value): value is Uint8Array | Buffer => Buffer.isBuffer(value) || isUint8Array(value)
)

const stateRowSchema = z.object({
  payload: binaryPayloadSchema,
})

const metaRowSchema = z.object({
  serverUrl: z.string(),
  hasTokens: z.number(),
  tokensExpireAt: z.number().nullable(),
})

export interface McpOAuthMeta {
  signedIn: boolean
  tokensExpireAt?: number
}

export class McpOAuthStore {
  private readonly db: SqliteDatabase
  private readonly cipher: CredentialCipher
  private readonly refreshChains = new Map<string, Promise<void>>()

  private constructor(db: SqliteDatabase, cipher: CredentialCipher) {
    this.db = db
    this.cipher = cipher
  }

  static async open(db: SqliteDatabase, cipher: CredentialCipher): Promise<McpOAuthStore> {
    await db.exec(CREATE_TABLE_SQL)
    return new McpOAuthStore(db, cipher)
  }

  isCipherAvailable(): Promise<boolean> {
    return this.cipher.isAvailable()
  }

  private withServerLock<T>(canonicalUrl: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.refreshChains.get(canonicalUrl) ?? Promise.resolve()
    const run = prev.then(fn)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.refreshChains.set(canonicalUrl, tail)
    void tail.finally(() => {
      if (this.refreshChains.get(canonicalUrl) === tail) this.refreshChains.delete(canonicalUrl)
    })
    return run
  }

  forServer(rawServerUrl: string): McpOAuthServerStore {
    const canonicalUrl = canonicalMcpServerUrl(rawServerUrl)
    if (!canonicalUrl) throw new Error('Invalid MCP server URL for OAuth storage.')
    return {
      load: async (): Promise<McpOAuthState | undefined> => {
        const row = await this.db.get(
          'SELECT payload FROM mcp_oauth_state WHERE server_key = ?',
          canonicalUrl
        )
        if (row === undefined) return undefined
        const parsedRow = stateRowSchema.safeParse(row)
        if (!parsedRow.success) return undefined
        const buf = Buffer.isBuffer(parsedRow.data.payload)
          ? parsedRow.data.payload
          : Buffer.from(parsedRow.data.payload)
        // Fail closed when keychain encryption is unavailable for an existing stored row.
        const plaintext = await this.cipher.decrypt(buf)
        try {
          const parsed: unknown = JSON.parse(plaintext)
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return undefined
          }
          const state = parsed as McpOAuthState
          if (state.serverUrl !== canonicalUrl) return undefined
          return state
        } catch {
          return undefined
        }
      },

      save: async (state: McpOAuthState): Promise<void> => {
        const normalized: McpOAuthState = { ...state, serverUrl: canonicalUrl }
        const encrypted = await this.cipher.encrypt(JSON.stringify(normalized))
        const hasTokens = normalized.tokens?.access_token ? 1 : 0
        const expiresAt =
          typeof normalized.tokensExpireAt === 'number' &&
          Number.isFinite(normalized.tokensExpireAt)
            ? normalized.tokensExpireAt
            : null
        await this.db.run(
          `INSERT INTO mcp_oauth_state
             (server_key, server_url, has_tokens, tokens_expire_at, payload, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(server_key) DO UPDATE SET
             server_url = excluded.server_url,
             has_tokens = excluded.has_tokens,
             tokens_expire_at = excluded.tokens_expire_at,
             payload = excluded.payload,
             updated_at = excluded.updated_at`,
          canonicalUrl,
          canonicalUrl,
          hasTokens,
          expiresAt,
          encrypted,
          Date.now()
        )
      },

      withRefreshLock: <T>(fn: () => Promise<T>): Promise<T> =>
        this.withServerLock(canonicalUrl, fn),
    }
  }

  async listServerAuthMeta(): Promise<Map<string, McpOAuthMeta>> {
    const rows = await this.db.all(
      'SELECT server_url AS serverUrl, has_tokens AS hasTokens, tokens_expire_at AS tokensExpireAt FROM mcp_oauth_state'
    )
    const result = new Map<string, McpOAuthMeta>()
    for (const row of rows) {
      const parsed = metaRowSchema.safeParse(row)
      if (!parsed.success) continue
      const meta: McpOAuthMeta = { signedIn: parsed.data.hasTokens === 1 }
      if (parsed.data.tokensExpireAt !== null) meta.tokensExpireAt = parsed.data.tokensExpireAt
      result.set(parsed.data.serverUrl, meta)
    }
    return result
  }

  async clearServer(rawServerUrl: string): Promise<void> {
    const canonicalUrl = canonicalMcpServerUrl(rawServerUrl)
    if (!canonicalUrl) return
    await this.withServerLock(canonicalUrl, async () => {
      await this.db.run('DELETE FROM mcp_oauth_state WHERE server_key = ?', canonicalUrl)
    })
  }
}
