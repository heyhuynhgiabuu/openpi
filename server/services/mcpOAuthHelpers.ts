import type { McpOAuthConfig } from '@earendil-works/pi-mcp'
import type { McpOAuthSettings, McpSignInRedirect } from '@earendil-works/pi-mcp/oauth'
import type { McpOAuthStatus } from '../../src/lib/ipc'
import { loadDurableMcpConfig, type DurableHttpMcpServer } from '../pi/durable/mcpConfig'
import { canonicalMcpServerUrl, isOAuthEligibleHttpServer } from './mcpOAuthUrl'
import { redact } from './secretRedact'

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000
export const SIGN_IN_STARTUP_TIMEOUT_MS = 30_000
export const MAX_ACTIVE_SIGN_INS_PER_DEVICE = 3
export const MAX_ACTIVE_SIGN_INS_GLOBAL = 8

const OAUTH_URL_QUERY_RE = /(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]+/gi
const OAUTH_PARAM_RE =
  /\b(code|state|access_token|refresh_token|id_token|client_secret|code_verifier)=[^\s&"',;]+/gi

export interface InFlightSignIn {
  phase: 'starting' | 'waiting' | 'completing'
  readonly serverName: string
  readonly canonicalUrl: string
  readonly ownerId?: string
  readonly shouldAbort?: () => boolean
  readonly controller: AbortController
  readonly done: Promise<void>
  authorization?: McpSignInRedirect
  resolveManualUrl?: (rawUrl: string) => void
}

export interface McpOAuthActionContext {
  agentDir: string
  cwd: string | null
  workspaceTrusted: boolean
  openExternal?: (url: string) => Promise<void>
  reloadMcp: (options?: { forceWorkspaces?: boolean }) => Promise<void>
}

export type McpAsyncSignInStartResult =
  | { kind: 'authorized' }
  | { kind: 'pending'; canonicalUrl: string; authorizationUrl: string; redirectUrl: string }
  | { kind: 'conflict'; error: string }
  | { kind: 'too_many'; error: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; error: string }

export type McpSubmitRedirectResult =
  | { kind: 'ok' }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  | { kind: 'error'; error: string }

export function createInFlightSignIn(
  serverName: string,
  canonicalUrl: string,
  ownerId?: string,
  shouldAbort?: () => boolean
): { entry: InFlightSignIn; resolveDone: () => void } {
  const controller = new AbortController()
  let resolveDone: () => void = () => undefined
  const done = new Promise<void>((r) => {
    resolveDone = r
  })
  const entry: InFlightSignIn = {
    phase: 'starting',
    serverName,
    canonicalUrl,
    ownerId,
    shouldAbort,
    controller,
    done,
  }
  return { entry, resolveDone }
}

export function findEntriesByServerName(
  inFlightByUrl: ReadonlyMap<string, InFlightSignIn>,
  serverName: string
): InFlightSignIn[] {
  const out: InFlightSignIn[] = []
  for (const entry of inFlightByUrl.values()) {
    if (entry.serverName === serverName) out.push(entry)
  }
  return out
}

export function cancelEntriesForOwner(
  inFlightByUrl: ReadonlyMap<string, InFlightSignIn>,
  serverName: string,
  ownerId: string
): 'cancelled' | 'forbidden' | 'not_found' {
  const matching = findEntriesByServerName(inFlightByUrl, serverName)
  if (matching.length === 0) return 'not_found'
  const owned = matching.filter((e) => e.ownerId === ownerId)
  if (owned.length === 0) return 'forbidden'
  for (const entry of owned) entry.controller.abort()
  return 'cancelled'
}

export function abortEntriesForOwner(
  inFlightByUrl: ReadonlyMap<string, InFlightSignIn>,
  ownerId: string,
  onlyStale = false
): void {
  for (const entry of inFlightByUrl.values()) {
    if (entry.ownerId === ownerId && (!onlyStale || Boolean(entry.shouldAbort?.()))) {
      entry.controller.abort()
    }
  }
}

export function countEntriesForOwner(
  inFlightByUrl: ReadonlyMap<string, InFlightSignIn>,
  ownerId: string
): number {
  let count = 0
  for (const entry of inFlightByUrl.values()) {
    if (entry.ownerId === ownerId) count += 1
  }
  return count
}

export function buildOAuthStatusMap(
  meta: ReadonlyMap<string, { signedIn: boolean }>,
  authRequiredUrls: ReadonlySet<string>,
  inFlightUrls: Iterable<string>
): Map<string, McpOAuthStatus> {
  const inFlight = new Set(inFlightUrls)
  const statuses = new Map<string, McpOAuthStatus>()
  const allUrls = new Set<string>([...meta.keys(), ...authRequiredUrls, ...inFlight])
  for (const url of allUrls) {
    if (inFlight.has(url)) statuses.set(url, 'signing_in')
    else if (authRequiredUrls.has(url)) statuses.set(url, 'sign_in_required')
    else if (meta.get(url)?.signedIn) statuses.set(url, 'signed_in')
    else statuses.set(url, 'signed_out')
  }
  return statuses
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

export function sanitizeOAuthError(error: unknown, clientSecret?: string): string {
  const raw = error instanceof Error ? error.message : 'MCP OAuth sign-in failed.'
  let cleaned = redact(raw)
    .replace(OAUTH_URL_QUERY_RE, '$1?[REDACTED]')
    .replace(OAUTH_PARAM_RE, '$1=[REDACTED]')
  if (clientSecret && clientSecret.length > 0) {
    cleaned = cleaned.split(clientSecret).join('[REDACTED]')
  }
  const firstLine = cleaned.split(/\r?\n/)[0]?.trim() ?? ''
  if (!firstLine) return 'MCP OAuth sign-in failed.'
  return firstLine.length > 220 ? `${firstLine.slice(0, 219)}…` : firstLine
}

export function resolveHttpServerByName(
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
