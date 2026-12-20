import { app, session } from 'electron'
import { BROWSER_PARTITION } from './browser/browserSession'
import { resolveNetworkProxyFromEnv, type NetworkProxyStatus } from './networkProxyRules'

/**
 * Installs an isolated, non-persistent Electron network session (`openpi-api-net`)
 * behind `globalThis.fetch` for `http:`/`https:` requests so providers, OAuth flows,
 * HTTP MCP servers, and update checks honor OS system proxies (PAC/WPAD/SOCKS5),
 * OS root CAs, and corporate proxy environment variables without sharing cookies
 * with BrowserView or `defaultSession`.
 */

export const API_NET_PARTITION = 'openpi-api-net'
export const UPDATER_PARTITION = 'electron-updater'

const DEFAULT_STATUS: NetworkProxyStatus = {
  mode: 'system',
  proxyRules: null,
  proxyBypassRules: null,
  envSources: [],
  warnings: [],
}

let originalFetch: typeof fetch | null = null
let currentStatus: NetworkProxyStatus = { ...DEFAULT_STATUS }

/**
 * Electron's `session.fetch` rejects `net::ERR_*` failures with plain `Error`
 * rather than `TypeError`. Normalize non-abort transport failures to `TypeError`
 * so Web Fetch / `pi-mcp` / provider SDK callers treat them identically to undici.
 */
export function normalizeNetworkFetchError(error: unknown): unknown {
  if (error instanceof TypeError) return error
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return error
    if (error.message.startsWith('net::ERR_')) {
      return new TypeError(`fetch failed (${error.message})`, { cause: error })
    }
  }
  return error
}

function extractRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function extractRedirectMode(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit
): RequestRedirect | undefined {
  if (init?.redirect !== undefined) return init.redirect
  if (input instanceof Request) return input.redirect
  return undefined
}

function isHttpOrHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Pure wrapper factory around `session.fetch` (unit-testable without Electron).
 * Delegates non-HTTP(S) schemes and `redirect: 'manual'` to `fallbackFetch`,
 * forces `credentials: 'omit'` on HTTP(S) requests, and normalizes `net::ERR_*`
 * transport failures to `TypeError`.
 */
export function createElectronNetworkFetch(deps: {
  sessionFetch: (input: string | Request, init?: RequestInit) => Promise<Response>
  fallbackFetch: typeof fetch
}): typeof fetch {
  return async (input, init) => {
    const redirect = extractRedirectMode(input, init)
    if (redirect === 'manual') {
      return deps.fallbackFetch(input, init)
    }
    const rawUrl = extractRequestUrl(input)
    if (!isHttpOrHttpsUrl(rawUrl)) {
      return deps.fallbackFetch(input, init)
    }
    const sessionInput: string | Request = input instanceof URL ? input.href : input
    const nextInit: RequestInit = init ? { ...init, credentials: 'omit' } : { credentials: 'omit' }
    try {
      return await deps.sessionFetch(sessionInput, nextInit)
    } catch (error) {
      throw normalizeNetworkFetchError(error)
    }
  }
}

/**
 * Non-browser User-Agent for `openpi-api-net`. Chromium's default `Electron/...`
 * UA triggers HTTP 429 bot-management blocks on endpoints such as
 * `platform.claude.com/v1/oauth/token`; caller-supplied headers still override it.
 */
export function buildApiNetUserAgent(version: string): string {
  const clean = version.trim()
  return clean ? `OpenPi/${clean}` : 'OpenPi'
}

/**
 * Configure Electron network partitions and wrap `globalThis.fetch`.
 * Must be awaited inside `app.whenReady()` before starting durable hosts or updaters.
 */
export async function installNetworkProxy(options?: {
  env?: NodeJS.ProcessEnv
  userAgent?: string
  log?: (level: 'info' | 'warn', text: string) => void
}): Promise<NetworkProxyStatus> {
  const resolved = resolveNetworkProxyFromEnv(options?.env ?? process.env)
  const apiSession = session.fromPartition(API_NET_PARTITION)
  apiSession.setUserAgent(options?.userAgent ?? buildApiNetUserAgent(app.getVersion()))
  await apiSession.setProxy(resolved.config)

  if (resolved.config.mode !== 'system') {
    // Match electron-updater's `{ cache: false }` partition options before initAutoUpdater.
    await session.fromPartition(UPDATER_PARTITION, { cache: false }).setProxy(resolved.config)
    await session.fromPartition(BROWSER_PARTITION).setProxy(resolved.config)
  }

  originalFetch ??= globalThis.fetch
  globalThis.fetch = createElectronNetworkFetch({
    sessionFetch: apiSession.fetch.bind(apiSession),
    fallbackFetch: originalFetch,
  })

  currentStatus = {
    mode: resolved.status.mode,
    proxyRules: resolved.status.proxyRules,
    proxyBypassRules: resolved.status.proxyBypassRules,
    envSources: [...resolved.status.envSources],
    warnings: [...resolved.status.warnings],
  }

  for (const warning of currentStatus.warnings) {
    options?.log?.('warn', `[network] ${warning}`)
  }
  const summary =
    currentStatus.mode === 'fixed_servers'
      ? `Proxy mode: fixed_servers (${currentStatus.proxyRules ?? ''})`
      : currentStatus.mode === 'direct'
        ? 'Proxy mode: direct (NO_PROXY=*)'
        : 'Proxy mode: system'
  options?.log?.('info', `[network] ${summary}`)

  return getNetworkProxyStatus()
}

export function getNetworkProxyStatus(): NetworkProxyStatus {
  return {
    mode: currentStatus.mode,
    proxyRules: currentStatus.proxyRules,
    proxyBypassRules: currentStatus.proxyBypassRules,
    envSources: [...currentStatus.envSources],
    warnings: [...currentStatus.warnings],
  }
}

export function restoreNetworkFetchForTests(): void {
  if (originalFetch) {
    globalThis.fetch = originalFetch
    originalFetch = null
  }
  currentStatus = { ...DEFAULT_STATUS }
}
