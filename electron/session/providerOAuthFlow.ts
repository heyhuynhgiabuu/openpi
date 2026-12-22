import type { AuthInteraction } from '@earendil-works/pi-ai'
import type { ProviderLoginEvent } from '../../src/lib/ipc'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import { isSafeOAuthAuthorizationUrl } from '../services/mcpOAuthUrl'

/**
 * Manages the single active provider OAuth login flow for Electron main.
 * Enforces cancellation, stale-event suppression, URL safety checks, and
 * automatic external-browser launch (RFC 8252).
 */

interface ActiveLogin {
  providerId: string
  controller: AbortController
}

interface PendingPrompt {
  providerId: string
  controller: AbortController
  resolve: (value: string) => void
  reject: (err: Error) => void
}

export interface ProviderOAuthFlowDeps {
  getModelsRuntime: () => Promise<Pick<OpenPiModelsRuntime, 'loginOAuth'>>
  emitLoginEvent: (event: ProviderLoginEvent) => void
  openExternal?: (url: string) => Promise<void> | void
  onLoginSuccess?: (providerId: string) => Promise<void> | void
  onSettled?: (providerId: string) => void
  onError?: (message: string) => void
}

export interface ProviderOAuthFlow {
  loginProvider(providerId: string): void
  resolveProviderPrompt(providerId: string, value: string): void
  cancelProviderLogin(providerId?: string): void
  waitForLoginSettled(providerId: string): Promise<void>
  cancelAllLogins(): void
}

function normalizeSafeOAuthUrl(rawUrl: string): string | null {
  return isSafeOAuthAuthorizationUrl(rawUrl) ? new URL(rawUrl).href : null
}

function formatUserFacingOAuthError(raw: string): string {
  if (/\bstatus=429\b/i.test(raw) || /rate_limit_error/i.test(raw)) {
    return "Rate limited by the provider's OAuth server (HTTP 429). Wait a few minutes and try signing in again."
  }
  return raw.replace(/;\s*stack=[\s\S]*$/i, '').trim()
}

export function createProviderOAuthFlow(deps: ProviderOAuthFlowDeps): ProviderOAuthFlow {
  let activeLogin: ActiveLogin | null = null
  let pendingPrompt: PendingPrompt | null = null
  const inFlightRuns = new Map<string, Set<Promise<void>>>()

  const isCurrent = (controller: AbortController): boolean =>
    activeLogin?.controller === controller && !controller.signal.aborted

  const clearPendingFor = (controller: AbortController, err: Error): void => {
    const entry = pendingPrompt
    if (!entry || entry.controller !== controller) return
    pendingPrompt = null
    entry.reject(err)
  }

  const launchExternal = (providerId: string, safeUrl: string): void => {
    if (!deps.openExternal) return
    void Promise.resolve(deps.openExternal(safeUrl)).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      deps.onError?.(`[providers] Failed to open browser for ${providerId}: ${msg}`)
    })
  }

  const waitForPrompt = (
    providerId: string,
    controller: AbortController,
    event: ProviderLoginEvent,
    promptSignal?: AbortSignal
  ): Promise<string> => {
    if (!isCurrent(controller)) return Promise.reject(new Error('Login cancelled'))
    if (promptSignal?.aborted) return Promise.reject(new Error('Prompt cancelled'))

    deps.emitLoginEvent(event)

    return new Promise<string>((resolve, reject) => {
      let settled = false

      const entry: PendingPrompt = {
        providerId,
        controller,
        resolve: (value) => {
          if (settled) return
          settled = true
          cleanup()
          if (pendingPrompt === entry) pendingPrompt = null
          resolve(value)
        },
        reject: (err) => {
          if (settled) return
          settled = true
          cleanup()
          if (pendingPrompt === entry) pendingPrompt = null
          reject(err)
        },
      }

      const onLoginAbort = () => entry.reject(new Error('Login cancelled'))
      const onPromptAbort = () => entry.reject(new Error('Prompt cancelled'))

      const cleanup = () => {
        controller.signal.removeEventListener('abort', onLoginAbort)
        promptSignal?.removeEventListener('abort', onPromptAbort)
      }

      pendingPrompt = entry
      controller.signal.addEventListener('abort', onLoginAbort, { once: true })
      promptSignal?.addEventListener('abort', onPromptAbort, { once: true })
    })
  }

  const cancelProviderLogin = (providerId?: string): void => {
    if (!activeLogin) return
    if (providerId && activeLogin.providerId !== providerId) return
    const current = activeLogin
    activeLogin = null
    clearPendingFor(current.controller, new Error('Login cancelled'))
    current.controller.abort()
  }

  return {
    loginProvider(providerId: string): void {
      cancelProviderLogin()
      const controller = new AbortController()
      activeLogin = { providerId, controller }

      const run = (async () => {
        try {
          const runtime = await deps.getModelsRuntime()
          if (!isCurrent(controller)) return

          const interaction: AuthInteraction = {
            signal: controller.signal,
            prompt: (prompt) => {
              if (!isCurrent(controller)) return Promise.reject(new Error('Login cancelled'))
              if (prompt.type === 'select') {
                return waitForPrompt(
                  providerId,
                  controller,
                  {
                    type: 'select',
                    message: prompt.message,
                    options: prompt.options.map((opt) => ({ id: opt.id, label: opt.label })),
                  },
                  prompt.signal
                )
              }
              const promptEvent: Extract<ProviderLoginEvent, { type: 'prompt' }> = {
                type: 'prompt',
                message: prompt.message,
              }
              if (prompt.placeholder) promptEvent.placeholder = prompt.placeholder
              if (prompt.type === 'text') promptEvent.allowEmpty = true
              return waitForPrompt(providerId, controller, promptEvent, prompt.signal)
            },
            notify: (event) => {
              if (!isCurrent(controller)) return
              if (event.type === 'auth_url') {
                const safeUrl = normalizeSafeOAuthUrl(event.url)
                if (!safeUrl) {
                  deps.onError?.(`[providers] Refused unsafe OAuth URL for ${providerId}`)
                  return
                }
                deps.emitLoginEvent(
                  event.instructions
                    ? { type: 'auth', url: safeUrl, instructions: event.instructions }
                    : { type: 'auth', url: safeUrl }
                )
                launchExternal(providerId, safeUrl)
              } else if (event.type === 'progress' || event.type === 'info') {
                deps.emitLoginEvent({ type: 'progress', message: event.message })
              } else if (event.type === 'device_code') {
                const safeUri = normalizeSafeOAuthUrl(event.verificationUri)
                if (!safeUri) {
                  deps.onError?.(`[providers] Refused unsafe OAuth URL for ${providerId}`)
                  return
                }
                const codeEvent: Extract<ProviderLoginEvent, { type: 'device_code' }> = {
                  type: 'device_code',
                  verificationUri: safeUri,
                  userCode: event.userCode,
                }
                if (event.intervalSeconds !== undefined) {
                  codeEvent.intervalSeconds = event.intervalSeconds
                }
                if (event.expiresInSeconds !== undefined) {
                  codeEvent.expiresInSeconds = event.expiresInSeconds
                }
                deps.emitLoginEvent(codeEvent)
                if (event.openBrowserOnConfirm !== false) {
                  launchExternal(providerId, safeUri)
                }
              }
            },
          }

          await runtime.loginOAuth(providerId, interaction)
          // Reflect persisted credentials even if abort raced with commit.
          await deps.onLoginSuccess?.(providerId)
          if (isCurrent(controller)) deps.emitLoginEvent({ type: 'success' })
        } catch (error) {
          if (!isCurrent(controller)) return
          const message = error instanceof Error ? error.message : String(error)
          deps.emitLoginEvent({ type: 'error', message: formatUserFacingOAuthError(message) })
          deps.onError?.(`[providers] OAuth login failed for ${providerId}: ${message}`)
        } finally {
          if (pendingPrompt?.controller === controller) pendingPrompt = null
          if (activeLogin?.controller === controller) {
            activeLogin = null
            deps.onSettled?.(providerId)
          }
        }
      })()
      let set = inFlightRuns.get(providerId)
      if (!set) {
        set = new Set<Promise<void>>()
        inFlightRuns.set(providerId, set)
      }
      set.add(run)
      void run
        .finally(() => {
          const current = inFlightRuns.get(providerId)
          if (!current) return
          current.delete(run)
          if (current.size === 0) inFlightRuns.delete(providerId)
        })
        .catch(() => undefined)
    },

    resolveProviderPrompt(providerId: string, value: string): void {
      if (!pendingPrompt || pendingPrompt.providerId !== providerId) return
      if (!isCurrent(pendingPrompt.controller)) return
      const entry = pendingPrompt
      pendingPrompt = null
      entry.resolve(value)
    },

    cancelProviderLogin,

    async waitForLoginSettled(providerId: string): Promise<void> {
      while (true) {
        const set = inFlightRuns.get(providerId)
        if (!set || set.size === 0) return
        await Promise.allSettled([...set])
      }
    },

    cancelAllLogins(): void {
      cancelProviderLogin()
    },
  }
}
