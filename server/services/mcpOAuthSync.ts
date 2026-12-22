import {
  completeMcpSignIn,
  listenForLoopbackSignIn,
  McpSignInCancelledError,
  startMcpSignIn,
  waitForLoopbackSignIn,
  type McpOAuthServerStore,
  type OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth'
import type { McpMutationResult } from '../../src/lib/ipc'
import type { DurableHttpMcpServer } from '../pi/durable/mcpConfig'
import {
  buildMcpOAuthSettings,
  sanitizeOAuthError,
  SIGN_IN_TIMEOUT_MS,
  type InFlightSignIn,
  type McpOAuthActionContext,
} from './mcpOAuthHelpers'
import { isSafeOAuthAuthorizationUrl } from './mcpOAuthUrl'

export interface SyncMcpSignInParams {
  readonly entry: InFlightSignIn
  readonly server: DurableHttpMcpServer
  readonly canonicalUrl: string
  readonly serverStore: McpOAuthServerStore
  readonly challenge?: OAuthChallenge
  readonly ctx: McpOAuthActionContext
  readonly onAuthorized: () => void
  readonly releaseEntry: () => void
  readonly resolveDone: () => void
}

export async function executeSyncMcpSignIn(
  params: SyncMcpSignInParams
): Promise<McpMutationResult> {
  const { entry, server, canonicalUrl, serverStore, ctx } = params
  const timer = setTimeout(() => entry.controller.abort(), SIGN_IN_TIMEOUT_MS)
  try {
    const settings = buildMcpOAuthSettings(server.oauth)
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
        challenge: params.challenge,
        signal: entry.controller.signal,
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
          signal: entry.controller.signal,
        })
        await completeMcpSignIn({
          serverUrl: canonicalUrl,
          store: serverStore,
          settings,
          clientName: 'OpenPi',
          redirectUrl: loopback.redirectUrl,
          authorization: start,
          response,
          signal: entry.controller.signal,
        })
      }
    } finally {
      await loopback.callback.close().catch(() => undefined)
    }
    params.onAuthorized()
    await ctx.reloadMcp({ forceWorkspaces: true })
    return { ok: true }
  } catch (error) {
    if (error instanceof McpSignInCancelledError || entry.controller.signal.aborted) {
      return { ok: false, cancelled: true }
    }
    return { ok: false, error: sanitizeOAuthError(error, server.oauth?.clientSecret) }
  } finally {
    clearTimeout(timer)
    params.releaseEntry()
    params.resolveDone()
  }
}
