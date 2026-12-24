import {
  completeMcpSignIn,
  listenForLoopbackSignIn,
  McpSignInCancelledError,
  startMcpSignIn,
  waitForLoopbackSignIn,
  type McpLoopbackCallback,
  type McpOAuthServerStore,
  type McpOAuthSettings,
  type McpSignInRedirect,
  type OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth'
import { mcpOAuthEventSchema, type McpOAuthEvent } from '../../src/lib/ipc'
import {
  sanitizeOAuthError,
  SIGN_IN_STARTUP_TIMEOUT_MS,
  SIGN_IN_TIMEOUT_MS,
  type InFlightSignIn,
  type McpAsyncSignInStartResult,
} from './mcpOAuthHelpers'
import { isSafeOAuthAuthorizationUrl } from './mcpOAuthUrl'

export interface DetachedMcpSignInParams {
  readonly entry: InFlightSignIn
  readonly loopback: McpLoopbackCallback
  readonly authorization: McpSignInRedirect
  readonly serverStore: McpOAuthServerStore
  readonly settings: McpOAuthSettings
  readonly clientSecret?: string
  readonly timer: NodeJS.Timeout
  readonly shouldAbort?: () => boolean
  readonly reloadMcp: (options?: { forceWorkspaces?: boolean }) => Promise<void>
  readonly onAuthorized: () => void
  readonly onEvent: (event: McpOAuthEvent) => void
  readonly onFinally: () => void
  readonly resolveDone: () => void
}

function createManualRedirectPromise(entry: InFlightSignIn, signal: AbortSignal): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) {
      reject(new McpSignInCancelledError())
      return
    }
    const onAbort = () => {
      entry.resolveManualUrl = undefined
      reject(new McpSignInCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    entry.resolveManualUrl = (rawUrl: string) => {
      signal.removeEventListener('abort', onAbort)
      entry.resolveManualUrl = undefined
      resolve(rawUrl)
    }
  })
}

export async function runDetachedMcpSignIn(params: DetachedMcpSignInParams): Promise<void> {
  const { entry, loopback, authorization, serverStore, settings } = params
  const stopIfAborted = (): boolean => {
    if (params.shouldAbort?.()) return true
    if (entry.controller.signal.aborted) {
      params.onEvent({ type: 'cancelled', serverName: entry.serverName })
      return true
    }
    return false
  }
  try {
    if (stopIfAborted()) return
    const response = await waitForLoopbackSignIn({
      callback: loopback.callback,
      authorization,
      promptForRedirectUrl: (signal) => createManualRedirectPromise(entry, signal),
      signal: entry.controller.signal,
    })
    if (stopIfAborted()) return
    entry.phase = 'completing'
    entry.resolveManualUrl = undefined
    await completeMcpSignIn({
      serverUrl: entry.canonicalUrl,
      store: serverStore,
      settings,
      clientName: 'OpenPi',
      // Pass the caller's original loopback redirectUrl, NOT authorization.redirectUrl.
      redirectUrl: loopback.redirectUrl,
      authorization,
      response,
      signal: entry.controller.signal,
    })
    if (stopIfAborted()) return
    params.onAuthorized()
    await params.reloadMcp({ forceWorkspaces: true })
    if (stopIfAborted()) return
    params.onEvent({ type: 'success', serverName: entry.serverName })
  } catch (error) {
    if (params.shouldAbort?.()) return
    if (error instanceof McpSignInCancelledError || entry.controller.signal.aborted) {
      params.onEvent({ type: 'cancelled', serverName: entry.serverName })
    } else {
      params.onEvent({
        type: 'error',
        serverName: entry.serverName,
        message: sanitizeOAuthError(error, params.clientSecret),
      })
    }
  } finally {
    entry.resolveManualUrl = undefined
    clearTimeout(params.timer)
    await loopback.callback.close().catch(() => undefined)
    params.onFinally()
    params.resolveDone()
  }
}

export interface RunAsyncSignInParams {
  readonly entry: InFlightSignIn
  readonly serverName: string
  readonly canonicalUrl: string
  readonly serverStore: McpOAuthServerStore
  readonly settings: McpOAuthSettings
  readonly clientSecret?: string
  readonly challenge?: OAuthChallenge
  readonly startupTimeoutMs?: number
  readonly shouldAbort?: () => boolean
  readonly reloadMcp: (options?: { forceWorkspaces?: boolean }) => Promise<void>
  readonly onAuthorized: () => void
  readonly onEvent: (event: McpOAuthEvent) => void
  readonly releaseEntry: () => void
  readonly resolveDone: () => void
}

export async function executeAsyncMcpSignIn(
  params: RunAsyncSignInParams
): Promise<McpAsyncSignInStartResult> {
  const { entry, canonicalUrl, serverStore, settings, serverName } = params
  const timer = setTimeout(() => entry.controller.abort(), SIGN_IN_TIMEOUT_MS)
  timer.unref?.()
  const startupTimeout = new AbortController()
  const startupTimer = setTimeout(
    () => startupTimeout.abort(),
    params.startupTimeoutMs ?? SIGN_IN_STARTUP_TIMEOUT_MS
  )
  startupTimer.unref?.()
  let loopback: McpLoopbackCallback | null = null
  let detached = false
  const aborted = () => entry.controller.signal.aborted || Boolean(params.shouldAbort?.())
  try {
    if (aborted()) return { kind: 'cancelled' }
    const startSignal = AbortSignal.any([entry.controller.signal, startupTimeout.signal])
    loopback = await listenForLoopbackSignIn({
      serverUrl: canonicalUrl,
      store: serverStore,
      settings,
    })
    if (aborted()) return { kind: 'cancelled' }
    const start = await startMcpSignIn({
      serverUrl: canonicalUrl,
      store: serverStore,
      settings,
      clientName: 'OpenPi',
      redirectUrl: loopback.redirectUrl,
      challenge: params.challenge,
      signal: startSignal,
    })
    clearTimeout(startupTimer)
    if (aborted()) return { kind: 'cancelled' }
    if (start.kind === 'authorized') {
      await loopback.callback.close().catch(() => undefined)
      loopback = null
      if (aborted()) return { kind: 'cancelled' }
      params.onAuthorized()
      entry.phase = 'completing'
      detached = true
      clearTimeout(timer)
      // Release entry/done only after reloadMcp settles so close()/signOut() and re-sign-in serialize.
      void Promise.resolve()
        .then(() => {
          if (aborted()) return false
          return params.reloadMcp({ forceWorkspaces: true }).then(() => true)
        })
        .then(
          (reloaded) => {
            if (!reloaded || aborted()) return
            params.onEvent({ type: 'success', serverName })
          },
          (error) => {
            if (aborted()) return
            params.onEvent({
              type: 'error',
              serverName,
              message: sanitizeOAuthError(error, params.clientSecret),
            })
          }
        )
        .finally(() => {
          params.releaseEntry()
          params.resolveDone()
        })
        .catch(() => undefined)
      return { kind: 'authorized' }
    }
    const authEvent = mcpOAuthEventSchema.safeParse({
      type: 'auth',
      serverName,
      authorizationUrl: start.authorizationUrl,
      redirectUrl: start.redirectUrl,
    })
    if (!authEvent.success) {
      return {
        kind: 'error',
        error: isSafeOAuthAuthorizationUrl(start.authorizationUrl)
          ? 'Authorization server returned an invalid or oversized authorization/redirect URL.'
          : 'Authorization server returned an unsafe redirect URL (HTTPS required).',
      }
    }
    if (aborted()) return { kind: 'cancelled' }
    entry.phase = 'waiting'
    entry.authorization = start
    params.onEvent(authEvent.data)
    detached = true
    void runDetachedMcpSignIn({
      entry,
      loopback,
      authorization: start,
      serverStore,
      settings,
      clientSecret: params.clientSecret,
      timer,
      shouldAbort: params.shouldAbort,
      reloadMcp: params.reloadMcp,
      onAuthorized: params.onAuthorized,
      onEvent: params.onEvent,
      onFinally: params.releaseEntry,
      resolveDone: params.resolveDone,
    }).catch(() => undefined)
    return {
      kind: 'pending',
      canonicalUrl,
      authorizationUrl: start.authorizationUrl,
      redirectUrl: start.redirectUrl,
    }
  } catch (error) {
    if (startupTimeout.signal.aborted && !entry.controller.signal.aborted) {
      return { kind: 'error', error: 'Timed out starting MCP OAuth sign-in.' }
    }
    if (error instanceof McpSignInCancelledError || aborted()) {
      return { kind: 'cancelled' }
    }
    return { kind: 'error', error: sanitizeOAuthError(error, params.clientSecret) }
  } finally {
    clearTimeout(startupTimer)
    if (!detached) {
      clearTimeout(timer)
      if (loopback) await loopback.callback.close().catch(() => undefined)
      params.releaseEntry()
      params.resolveDone()
    }
  }
}
