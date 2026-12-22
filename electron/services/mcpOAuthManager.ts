import {
  createMcpAuthProvider,
  McpOAuthAuthorizationRequiredError,
  responseFromRedirectUrl,
  type McpAuthProvider,
  type OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth'
import type { McpMutationResult, McpOAuthEvent, McpOAuthStatus } from '../../src/lib/ipc'
import type { DurableHttpMcpServer } from '../pi/durable/mcpConfig'
import { executeAsyncMcpSignIn } from './mcpOAuthAsync'
import {
  buildMcpOAuthSettings,
  cancelEntriesForOwner,
  createInFlightSignIn,
  findEntriesByServerName,
  MAX_ACTIVE_SIGN_INS_GLOBAL,
  MAX_ACTIVE_SIGN_INS_PER_DEVICE,
  resolveHttpServerByName,
  sanitizeOAuthError,
  type InFlightSignIn,
  type McpAsyncSignInStartResult,
  type McpOAuthActionContext,
  type McpSubmitRedirectResult,
} from './mcpOAuthHelpers'
import type { McpOAuthStore } from './mcpOAuthStore'
import { executeSyncMcpSignIn } from './mcpOAuthSync'
import { canonicalMcpServerUrl, isOAuthEligibleHttpServer } from './mcpOAuthUrl'

export { buildMcpOAuthSettings, sanitizeOAuthError, type McpOAuthActionContext }

const CIPHER_UNAVAILABLE_ERROR = 'Credential encryption is unavailable; cannot store OAuth tokens.'
const CONFLICT_ERROR = 'Another device is already signing in to this MCP server.'

export class McpOAuthManager {
  private readonly store: McpOAuthStore
  private readonly challengesByUrl = new Map<string, OAuthChallenge>()
  private readonly authRequiredUrls = new Set<string>()
  private readonly inFlightByUrl = new Map<string, InFlightSignIn>()
  private readonly activeProviders = new Set<McpAuthProvider>()

  constructor(store: McpOAuthStore) {
    this.store = store
  }

  createAuthProvider(server: DurableHttpMcpServer): McpAuthProvider | undefined {
    if (!isOAuthEligibleHttpServer(server)) return undefined
    const canonicalUrl = canonicalMcpServerUrl(server.url)
    if (!canonicalUrl) return undefined
    const inner = createMcpAuthProvider({
      serverUrl: canonicalUrl,
      store: this.store.forServer(canonicalUrl),
      clientName: 'OpenPi',
      settings: () => buildMcpOAuthSettings(server.oauth),
      onChallenge: (challenge) => {
        this.challengesByUrl.set(canonicalUrl, challenge)
      },
    })
    const wrapped: McpAuthProvider = {
      token: () => inner.token(),
      onUnauthorized: async (ctx) => {
        try {
          await inner.onUnauthorized?.(ctx)
          this.clearAuthFlags(canonicalUrl)
        } catch (error) {
          if (error instanceof McpOAuthAuthorizationRequiredError) {
            this.authRequiredUrls.add(canonicalUrl)
          }
          throw error
        }
      },
      settled: () => inner.settled(),
    }
    this.activeProviders.add(wrapped)
    return wrapped
  }

  releaseAuthProvider(provider: McpAuthProvider): void {
    this.activeProviders.delete(provider)
  }

  onServerConnected(serverUrl: string): void {
    const canonicalUrl = canonicalMcpServerUrl(serverUrl)
    if (canonicalUrl) this.clearAuthFlags(canonicalUrl)
  }

  onAuthRequired(serverUrl: string): void {
    const canonicalUrl = canonicalMcpServerUrl(serverUrl)
    if (canonicalUrl) this.authRequiredUrls.add(canonicalUrl)
  }

  getInFlightOwnerByServerName(serverName: string): string | undefined {
    return findEntriesByServerName(this.inFlightByUrl, serverName)[0]?.ownerId
  }

  hasOtherOwnerByServerName(serverName: string, ownerId: string): boolean {
    return findEntriesByServerName(this.inFlightByUrl, serverName).some(
      (e) => e.ownerId !== ownerId
    )
  }

  getInFlightOwnerByCanonicalUrl(canonicalUrl: string): string | undefined {
    return this.inFlightByUrl.get(canonicalUrl)?.ownerId
  }

  resolveCanonicalUrl(
    serverName: string,
    ctx: Pick<McpOAuthActionContext, 'agentDir' | 'cwd' | 'workspaceTrusted'>
  ): string | null {
    const resolved = resolveHttpServerByName(serverName, ctx)
    return 'error' in resolved ? null : resolved.canonicalUrl
  }

  cancelSignIn(serverName: string): void {
    for (const entry of findEntriesByServerName(this.inFlightByUrl, serverName)) {
      entry.controller.abort()
    }
  }

  cancelSignInForOwner(
    serverName: string,
    ownerId: string
  ): 'cancelled' | 'forbidden' | 'not_found' {
    return cancelEntriesForOwner(this.inFlightByUrl, serverName, ownerId)
  }

  async cancelSignInAndWait(serverName: string): Promise<void> {
    const matches = findEntriesByServerName(this.inFlightByUrl, serverName)
    for (const entry of matches) entry.controller.abort()
    await Promise.allSettled(matches.map((entry) => entry.done))
  }

  cancelSignInsByOwner(ownerId: string): void {
    for (const entry of this.inFlightByUrl.values()) {
      if (entry.ownerId === ownerId) entry.controller.abort()
    }
  }

  private clearAuthFlags(canonicalUrl: string): void {
    this.authRequiredUrls.delete(canonicalUrl)
    this.challengesByUrl.delete(canonicalUrl)
  }

  private createEntry(serverName: string, canonicalUrl: string, ownerId?: string) {
    const created = createInFlightSignIn(serverName, canonicalUrl, ownerId)
    this.inFlightByUrl.set(canonicalUrl, created.entry)
    return created
  }

  private countOwnerSignIns(ownerId: string): number {
    let count = 0
    for (const entry of this.inFlightByUrl.values()) {
      if (entry.ownerId === ownerId) count += 1
    }
    return count
  }

  private releaseEntry(canonicalUrl: string, entry: InFlightSignIn): void {
    if (this.inFlightByUrl.get(canonicalUrl) === entry) this.inFlightByUrl.delete(canonicalUrl)
  }

  async startAsyncSignIn(
    serverName: string,
    ctx: McpOAuthActionContext,
    opts: {
      ownerId: string
      onEvent: (event: McpOAuthEvent) => void
      startupTimeoutMs?: number
      shouldAbort?: () => boolean
    }
  ): Promise<McpAsyncSignInStartResult> {
    if (!(await this.store.isCipherAvailable())) {
      return { kind: 'error', error: CIPHER_UNAVAILABLE_ERROR }
    }
    const resolved = resolveHttpServerByName(serverName, ctx)
    if ('error' in resolved) return { kind: 'error', error: resolved.error }
    const { server, canonicalUrl } = resolved
    const prior = this.inFlightByUrl.get(canonicalUrl)
    if (prior) {
      if (prior.ownerId !== opts.ownerId) return { kind: 'conflict', error: CONFLICT_ERROR }
      prior.controller.abort()
      await prior.done
    }
    if (this.inFlightByUrl.has(canonicalUrl)) return { kind: 'conflict', error: CONFLICT_ERROR }
    if (
      this.inFlightByUrl.size >= MAX_ACTIVE_SIGN_INS_GLOBAL ||
      this.countOwnerSignIns(opts.ownerId) >= MAX_ACTIVE_SIGN_INS_PER_DEVICE
    ) {
      return { kind: 'too_many', error: 'Too many MCP sign-ins are already in progress.' }
    }
    const { entry, resolveDone } = this.createEntry(serverName, canonicalUrl, opts.ownerId)
    return executeAsyncMcpSignIn({
      entry,
      serverName,
      canonicalUrl,
      serverStore: this.store.forServer(canonicalUrl),
      settings: buildMcpOAuthSettings(server.oauth),
      clientSecret: server.oauth?.clientSecret,
      challenge: this.challengesByUrl.get(canonicalUrl),
      startupTimeoutMs: opts.startupTimeoutMs,
      shouldAbort: opts.shouldAbort,
      reloadMcp: ctx.reloadMcp,
      onAuthorized: () => this.clearAuthFlags(canonicalUrl),
      onEvent: opts.onEvent,
      releaseEntry: () => this.releaseEntry(canonicalUrl, entry),
      resolveDone,
    })
  }

  submitRedirectUrl(serverName: string, rawUrl: string, ownerId: string): McpSubmitRedirectResult {
    const matching = findEntriesByServerName(this.inFlightByUrl, serverName)
    if (matching.length === 0) return { kind: 'not_found' }
    const entry = matching.find((e) => e.ownerId === ownerId)
    if (!entry) return { kind: 'forbidden' }
    if (entry.phase === 'completing') return { kind: 'ok' }
    if (entry.phase !== 'waiting' || !entry.authorization || !entry.resolveManualUrl) {
      return { kind: 'error', error: 'Sign-in is not ready for a redirect URL yet.' }
    }
    try {
      responseFromRedirectUrl(rawUrl, entry.authorization)
    } catch (error) {
      return { kind: 'error', error: sanitizeOAuthError(error) }
    }
    entry.phase = 'completing'
    const resolveManual = entry.resolveManualUrl
    entry.resolveManualUrl = undefined
    resolveManual(rawUrl)
    return { kind: 'ok' }
  }

  async signIn(serverName: string, ctx: McpOAuthActionContext): Promise<McpMutationResult> {
    if (!(await this.store.isCipherAvailable())) {
      return { ok: false, error: CIPHER_UNAVAILABLE_ERROR }
    }
    const resolved = resolveHttpServerByName(serverName, ctx)
    if ('error' in resolved) return { ok: false, error: resolved.error }
    const { server, canonicalUrl } = resolved
    const prior = this.inFlightByUrl.get(canonicalUrl)
    if (prior) {
      prior.controller.abort()
      await prior.done
    }
    const { entry, resolveDone } = this.createEntry(serverName, canonicalUrl)
    return executeSyncMcpSignIn({
      entry,
      server,
      canonicalUrl,
      serverStore: this.store.forServer(canonicalUrl),
      challenge: this.challengesByUrl.get(canonicalUrl),
      ctx,
      onAuthorized: () => this.clearAuthFlags(canonicalUrl),
      releaseEntry: () => this.releaseEntry(canonicalUrl, entry),
      resolveDone,
    })
  }

  async signOut(serverName: string, ctx: McpOAuthActionContext): Promise<McpMutationResult> {
    const resolved = resolveHttpServerByName(serverName, ctx)
    if ('error' in resolved) return { ok: false, error: resolved.error }
    const { canonicalUrl } = resolved
    const prior = this.inFlightByUrl.get(canonicalUrl)
    if (prior) {
      prior.controller.abort()
      await prior.done
    }
    await this.store.clearServer(canonicalUrl)
    this.clearAuthFlags(canonicalUrl)
    await ctx.reloadMcp({ forceWorkspaces: true })
    return { ok: true }
  }

  async listStatuses(): Promise<Map<string, McpOAuthStatus>> {
    const meta = await this.store.listServerAuthMeta()
    const statuses = new Map<string, McpOAuthStatus>()
    const allUrls = new Set<string>([
      ...meta.keys(),
      ...this.authRequiredUrls,
      ...this.inFlightByUrl.keys(),
    ])
    for (const url of allUrls) {
      if (this.inFlightByUrl.has(url)) statuses.set(url, 'signing_in')
      else if (this.authRequiredUrls.has(url)) statuses.set(url, 'sign_in_required')
      else if (meta.get(url)?.signedIn) statuses.set(url, 'signed_in')
      else statuses.set(url, 'signed_out')
    }
    return statuses
  }

  async close(): Promise<void> {
    const inFlight = [...this.inFlightByUrl.values()]
    for (const entry of inFlight) entry.controller.abort()
    await Promise.allSettled(inFlight.map((entry) => entry.done))
    const providers = [...this.activeProviders]
    this.activeProviders.clear()
    await Promise.allSettled(providers.map((p) => p.settled()))
  }
}
