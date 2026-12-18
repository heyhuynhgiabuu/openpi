import type { McpOAuthConfig } from '@earendil-works/pi-mcp'
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  McpOAuthAuthorizationRequiredError,
  McpSignInCancelledError,
  startMcpSignIn,
  waitForLoopbackSignIn,
  type McpAuthProvider,
  type McpOAuthSettings,
  type OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth'
import type { McpMutationResult, McpOAuthStatus } from '../../src/lib/ipc'
import { loadDurableMcpConfig, type DurableHttpMcpServer } from '../pi/durable/mcpConfig'
import type { McpOAuthStore } from './mcpOAuthStore'
import {
  canonicalMcpServerUrl,
  isOAuthEligibleHttpServer,
  isSafeOAuthAuthorizationUrl,
} from './mcpOAuthUrl'
import { redact } from './secretRedact'

/**
 * Desktop-only OAuth manager for HTTP MCP servers.
 * Never accepts raw URLs from the renderer; resolves server config from disk via
 * `loadDurableMcpConfig`, validates authorization URLs, and scrubs secrets from errors.
 */

const SIGN_IN_TIMEOUT_MS = 5 * 60_000

interface InFlightSignIn {
  serverName: string
  controller: AbortController
  done: Promise<void>
}

export interface McpOAuthActionContext {
  agentDir: string
  cwd: string | null
  workspaceTrusted: boolean
  openExternal?: (url: string) => Promise<void>
  reloadMcp: (options?: { forceWorkspaces?: boolean }) => Promise<void>
}

export function buildMcpOAuthSettings(oauth?: McpOAuthConfig): McpOAuthSettings {
  if (!oauth) return {}
  const settings: McpOAuthSettings = {}
  if (oauth.clientId !== undefined) settings.clientId = oauth.clientId
  if (oauth.clientSecret !== undefined) settings.clientSecret = oauth.clientSecret
  if (oauth.callbackPort !== undefined) settings.callbackPort = oauth.callbackPort
  if (oauth.callbackUrl !== undefined) settings.callbackUrl = oauth.callbackUrl
  if (oauth.scope !== undefined) settings.scope = oauth.scope
  if (oauth.clientName !== undefined) settings.clientName = oauth.clientName
  if (oauth.clientRegistration === 'auto' || oauth.clientRegistration === 'dcr') {
    settings.clientRegistration = oauth.clientRegistration
  }
  if (oauth.authServerMetadataUrl !== undefined) {
    settings.authServerMetadataUrl = new URL(oauth.authServerMetadataUrl)
  }
  return settings
}

function sanitizeOAuthError(error: unknown, clientSecret?: string): string {
  const raw = error instanceof Error ? error.message : 'MCP OAuth sign-in failed.'
  let cleaned = redact(raw)
  if (clientSecret && clientSecret.length > 0) {
    cleaned = cleaned.split(clientSecret).join('[REDACTED]')
  }
  const firstLine = cleaned.split(/\r?\n/)[0]?.trim() ?? ''
  if (!firstLine) return 'MCP OAuth sign-in failed.'
  return firstLine.length > 220 ? `${firstLine.slice(0, 219)}…` : firstLine
}

function resolveHttpServerByName(
  serverName: string,
  ctx: Pick<McpOAuthActionContext, 'agentDir' | 'cwd' | 'workspaceTrusted'>
): { server: DurableHttpMcpServer; canonicalUrl: string } | { error: string } {
  const cfg = loadDurableMcpConfig({
    agentDir: ctx.agentDir,
    workspacePath: ctx.cwd ?? '',
    projectTrusted: Boolean(ctx.cwd && ctx.workspaceTrusted),
  })
  const found = cfg.servers.find((s) => s.name === serverName)
  if (!found || found.transport !== 'http') {
    return { error: `HTTP MCP server "${serverName}" is not configured or not trusted.` }
  }
  if (!isOAuthEligibleHttpServer(found)) {
    return { error: `MCP server "${serverName}" uses a static Authorization header, not OAuth.` }
  }
  const canonicalUrl = canonicalMcpServerUrl(found.url)
  if (!canonicalUrl) return { error: `MCP server "${serverName}" has an invalid HTTP URL.` }
  return { server: found, canonicalUrl }
}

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
        // Only record challenge metadata; do NOT mark authRequired yet because auto-refresh may succeed.
        this.challengesByUrl.set(canonicalUrl, challenge)
      },
    })

    const wrapped: McpAuthProvider = {
      token: () => inner.token(),
      onUnauthorized: async (ctx) => {
        try {
          await inner.onUnauthorized?.(ctx)
          this.authRequiredUrls.delete(canonicalUrl)
          this.challengesByUrl.delete(canonicalUrl)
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
    if (!canonicalUrl) return
    this.authRequiredUrls.delete(canonicalUrl)
    this.challengesByUrl.delete(canonicalUrl)
  }

  onAuthRequired(serverUrl: string): void {
    const canonicalUrl = canonicalMcpServerUrl(serverUrl)
    if (canonicalUrl) this.authRequiredUrls.add(canonicalUrl)
  }

  cancelSignIn(serverName: string): void {
    for (const entry of this.inFlightByUrl.values()) {
      if (entry.serverName === serverName) entry.controller.abort()
    }
  }

  async signIn(serverName: string, ctx: McpOAuthActionContext): Promise<McpMutationResult> {
    if (!(await this.store.isCipherAvailable())) {
      return {
        ok: false,
        error: 'OS credential encryption (safeStorage) is unavailable; cannot store OAuth tokens.',
      }
    }
    const resolved = resolveHttpServerByName(serverName, ctx)
    if ('error' in resolved) return { ok: false, error: resolved.error }
    const { server, canonicalUrl } = resolved

    const prior = this.inFlightByUrl.get(canonicalUrl)
    if (prior) {
      prior.controller.abort()
      await prior.done
    }

    const controller = new AbortController()
    let resolveDone: () => void = () => undefined
    const done = new Promise<void>((r) => {
      resolveDone = r
    })
    const entry: InFlightSignIn = { serverName, controller, done }
    this.inFlightByUrl.set(canonicalUrl, entry)

    const timer = setTimeout(() => controller.abort(), SIGN_IN_TIMEOUT_MS)
    try {
      const settings = buildMcpOAuthSettings(server.oauth)
      const serverStore = this.store.forServer(canonicalUrl)
      const loopback = await listenForLoopbackSignIn({
        serverUrl: canonicalUrl,
        store: serverStore,
        settings,
      })
      try {
        const start = await startMcpSignIn({
          serverUrl: canonicalUrl,
          store: serverStore,
          settings,
          clientName: 'OpenPi',
          redirectUrl: loopback.redirectUrl,
          challenge: this.challengesByUrl.get(canonicalUrl),
          signal: controller.signal,
        })
        if (start.kind === 'redirect') {
          if (!isSafeOAuthAuthorizationUrl(start.authorizationUrl)) {
            return {
              ok: false,
              error: 'Authorization server returned an unsafe redirect URL (HTTPS required).',
            }
          }
          if (!ctx.openExternal) {
            return { ok: false, error: 'Desktop browser launcher is unavailable.' }
          }
          await ctx.openExternal(start.authorizationUrl)
          const response = await waitForLoopbackSignIn({
            callback: loopback.callback,
            authorization: start,
            signal: controller.signal,
          })
          await completeMcpSignIn({
            serverUrl: canonicalUrl,
            store: serverStore,
            settings,
            clientName: 'OpenPi',
            redirectUrl: loopback.redirectUrl,
            authorization: start,
            response,
            signal: controller.signal,
          })
        }
      } finally {
        await loopback.callback.close().catch(() => undefined)
      }
      this.authRequiredUrls.delete(canonicalUrl)
      this.challengesByUrl.delete(canonicalUrl)
      await ctx.reloadMcp({ forceWorkspaces: true })
      return { ok: true }
    } catch (error) {
      if (error instanceof McpSignInCancelledError || controller.signal.aborted) {
        return { ok: false, cancelled: true }
      }
      return { ok: false, error: sanitizeOAuthError(error, server.oauth?.clientSecret) }
    } finally {
      clearTimeout(timer)
      if (this.inFlightByUrl.get(canonicalUrl) === entry) this.inFlightByUrl.delete(canonicalUrl)
      resolveDone()
    }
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
    this.authRequiredUrls.delete(canonicalUrl)
    this.challengesByUrl.delete(canonicalUrl)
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
