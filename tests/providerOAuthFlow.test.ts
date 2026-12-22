import type { AuthInteraction } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'
import { createProviderOAuthFlow } from '../electron/session/providerOAuthFlow'
import type { ProviderLoginEvent } from '../src/lib/ipc'

async function flushMicrotasks(count = 6): Promise<void> {
  for (let i = 0; i < count; i += 1) await Promise.resolve()
}

function makeHarness(
  loginOAuth: (providerId: string, interaction: AuthInteraction) => Promise<void>
) {
  const events: ProviderLoginEvent[] = []
  const errors: string[] = []
  const opened: string[] = []
  const onLoginSuccess = vi.fn(async () => undefined)
  const openExternal = vi.fn(async (url: string) => {
    opened.push(url)
  })
  const flow = createProviderOAuthFlow({
    getModelsRuntime: async () => ({ loginOAuth }),
    emitLoginEvent: (event) => events.push(event),
    openExternal,
    onLoginSuccess,
    onError: (msg) => errors.push(msg),
  })
  return { flow, events, errors, opened, onLoginSuccess, openExternal }
}

describe('createProviderOAuthFlow', () => {
  it('auto-opens safe auth_url and device_code URLs and skips openBrowserOnConfirm=false', async () => {
    const h = makeHarness(async (_providerId, interaction) => {
      interaction.notify({
        type: 'auth_url',
        url: 'https://claude.ai/oauth/authorize?state=abc',
        instructions: 'Sign in',
      })
      interaction.notify({
        type: 'device_code',
        verificationUri: 'https://github.com/login/device',
        userCode: 'ABCD-1234',
      })
      interaction.notify({
        type: 'device_code',
        verificationUri: 'https://example.com/no-auto',
        userCode: 'NOAUTO',
        openBrowserOnConfirm: false,
      })
      interaction.notify({
        type: 'auth_url',
        url: 'http://127.0.0.1:8080/auth',
      })
    })

    h.flow.loginProvider('anthropic')
    await flushMicrotasks()

    expect(h.opened).toEqual([
      'https://claude.ai/oauth/authorize?state=abc',
      'https://github.com/login/device',
      'http://127.0.0.1:8080/auth',
    ])
    expect(h.onLoginSuccess).toHaveBeenCalledWith('anthropic')
    expect(h.events.at(-1)).toEqual({ type: 'success' })
  })

  it('refuses unsafe OAuth URLs and continues login when openExternal rejects', async () => {
    const h = makeHarness(async (_providerId, interaction) => {
      interaction.notify({ type: 'auth_url', url: 'https://user:pass@example.com/auth' })
      interaction.notify({ type: 'auth_url', url: 'http://example.com/insecure' })
      interaction.notify({ type: 'auth_url', url: 'file:///etc/passwd' })
      interaction.notify({ type: 'auth_url', url: 'javascript:alert(1)' })
      interaction.notify({ type: 'auth_url', url: 'https://claude.ai/oauth/ok' })
    })
    h.openExternal.mockRejectedValueOnce(new Error('xdg-open missing'))

    h.flow.loginProvider('anthropic')
    await flushMicrotasks()

    expect(h.openExternal).toHaveBeenCalledTimes(1)
    expect(h.openExternal).toHaveBeenCalledWith('https://claude.ai/oauth/ok')
    expect(h.events.filter((e) => e.type === 'auth')).toEqual([
      { type: 'auth', url: 'https://claude.ai/oauth/ok' },
    ])
    expect(h.errors.some((msg) => msg.includes('xdg-open missing'))).toBe(true)
    expect(h.errors.some((msg) => msg.includes('unsafe OAuth URL'))).toBe(true)
    expect(h.events.at(-1)).toEqual({ type: 'success' })
  })

  it('formats 429 rate-limit errors concisely and strips raw stack traces from renderer errors', async () => {
    const rateLimit = makeHarness(async () => {
      throw new Error(
        'Token exchange request failed. status=429; body={"error":{"type":"rate_limit_error"}}; stack=Error: x\n    at postJson (file:///app/out/main/chunk.js:1:1)'
      )
    })
    rateLimit.flow.loginProvider('anthropic')
    await flushMicrotasks()
    expect(rateLimit.events.at(-1)).toEqual({
      type: 'error',
      message:
        "Rate limited by the provider's OAuth server (HTTP 429). Wait a few minutes and try signing in again.",
    })
    expect(rateLimit.errors[0]).toContain('status=429')
    expect(rateLimit.errors[0]).toContain('stack=Error')

    const generic = makeHarness(async () => {
      throw new Error(
        'Token exchange request failed. status=500; stack=Error: boom\n    at postJson (file:///app/out/main/chunk.js:1:1)'
      )
    })
    generic.flow.loginProvider('anthropic')
    await flushMicrotasks()
    expect(generic.events.at(-1)).toEqual({
      type: 'error',
      message: 'Token exchange request failed. status=500',
    })
  })

  it('does not open browser or emit events if cancelled before swallowed-abort auth_url notify', async () => {
    let captured: AuthInteraction | undefined
    const h = makeHarness(async (_providerId, interaction) => {
      captured = interaction
      await interaction
        .prompt({
          type: 'select',
          message: 'Select login method',
          options: [{ id: 'browser', label: 'Browser login' }],
        })
        .catch(() => undefined)
      // Mirrors pi-ai Anthropic swallowing callback abort and still calling notify('auth_url').
      interaction.notify({ type: 'auth_url', url: 'https://claude.ai/oauth/late' })
    })

    h.flow.loginProvider('anthropic')
    await flushMicrotasks()
    expect(captured).toBeDefined()
    h.flow.cancelProviderLogin('anthropic')
    await flushMicrotasks()

    expect(captured?.signal?.aborted).toBe(true)
    expect(h.opened).toEqual([])
    expect(
      h.events.some((e) => e.type === 'auth' || e.type === 'error' || e.type === 'success')
    ).toBe(false)
    expect(h.errors).toEqual([])
  })

  it('aborts prior login A when login B starts and ignores stale events and prompts for A', async () => {
    const interactions = new Map<string, AuthInteraction>()
    let rejectA: ((err: Error) => void) | undefined
    const h = makeHarness(async (providerId, interaction) => {
      interactions.set(providerId, interaction)
      if (providerId === 'anthropic') {
        const answer = await new Promise<string>((resolve, reject) => {
          rejectA = reject
          interaction.prompt({ type: 'text', message: 'A prompt' }).then(resolve, reject)
        }).catch(() => undefined)
        void answer
        interaction.notify({ type: 'auth_url', url: 'https://stale.example.com/a' })
        throw new Error('stale A error')
      }
      const value = await interaction.prompt({ type: 'manual_code', message: 'B code' })
      expect(value).toBe('code-b')
    })

    h.flow.loginProvider('anthropic')
    await flushMicrotasks()
    h.flow.loginProvider('openai-codex')
    await flushMicrotasks()

    expect(interactions.get('anthropic')?.signal?.aborted).toBe(true)
    rejectA?.(new Error('late A rejection'))
    h.flow.resolveProviderPrompt('anthropic', 'ignored')
    await flushMicrotasks()

    expect(h.opened).toEqual([])
    expect(h.events.some((e) => e.type === 'error')).toBe(false)

    h.flow.resolveProviderPrompt('openai-codex', 'code-b')
    await flushMicrotasks()
    expect(h.events.at(-1)).toEqual({ type: 'success' })
  })

  it('handles prompt.signal abort (callback won) without aborting login controller', async () => {
    const h = makeHarness(async (_providerId, interaction) => {
      const promptAbort = new AbortController()
      const manual = interaction
        .prompt({ type: 'manual_code', message: 'Paste code', signal: promptAbort.signal })
        .catch(() => 'aborted')
      await flushMicrotasks(2)
      promptAbort.abort()
      expect(await manual).toBe('aborted')
      expect(interaction.signal?.aborted).toBe(false)
    })

    h.flow.loginProvider('openrouter')
    await flushMicrotasks(12)

    expect(h.events.some((e) => e.type === 'error')).toBe(false)
    expect(h.events.at(-1)).toEqual({ type: 'success' })
  })

  it('sets allowEmpty only for text prompts and cancels active login via cancelAllLogins', async () => {
    let seenSignal: AbortSignal | undefined
    const h = makeHarness(async (_providerId, interaction) => {
      seenSignal = interaction.signal
      await interaction.prompt({
        type: 'text',
        message: 'GitHub Enterprise domain',
        placeholder: 'company.ghe.com',
      })
      await interaction.prompt({
        type: 'secret',
        message: 'Secret',
      })
    })

    h.flow.loginProvider('github-copilot')
    await flushMicrotasks()
    expect(h.events[0]).toEqual({
      type: 'prompt',
      message: 'GitHub Enterprise domain',
      placeholder: 'company.ghe.com',
      allowEmpty: true,
    })

    h.flow.resolveProviderPrompt('github-copilot', '')
    await flushMicrotasks()
    expect(h.events[1]).toEqual({
      type: 'prompt',
      message: 'Secret',
    })

    h.flow.cancelAllLogins()
    await flushMicrotasks()
    expect(seenSignal?.aborted).toBe(true)
    expect(h.events.some((e) => e.type === 'error' || e.type === 'success')).toBe(false)
  })

  it('tracks overlapping cancelled + restarted runs and sync/onSettled throws without leaking or deadlocking waitForLoginSettled', async () => {
    const run1Gate: { release: (() => void) | null } = { release: null }
    let callCount = 0
    const settled: string[] = []
    const onSettled = vi.fn(() => {
      throw new Error('observer threw')
    })
    const flow = createProviderOAuthFlow({
      getModelsRuntime: async () => ({
        loginOAuth: async () => {
          callCount += 1
          if (callCount === 1) {
            await new Promise<void>((resolve) => {
              run1Gate.release = resolve
            })
            settled.push('run1')
            return
          }
          settled.push('run2-failed')
          throw new Error('rate limit')
        },
      }),
      emitLoginEvent: () => undefined,
      onSettled,
    })

    flow.loginProvider('anthropic')
    await flushMicrotasks()
    // Restart same provider while run1 is still unwinding; run2 fails fast.
    flow.loginProvider('anthropic')
    await flushMicrotasks(6)
    expect(settled).toEqual(['run2-failed'])

    let waitedDone = false
    const waitPromise = flow.waitForLoginSettled('anthropic').then(() => {
      waitedDone = true
    })
    await flushMicrotasks(4)
    expect(waitedDone).toBe(false)

    run1Gate.release?.()
    await waitPromise
    expect(waitedDone).toBe(true)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(settled).toEqual(['run2-failed', 'run1'])

    // Synchronous getModelsRuntime throw must also clean up without spinning waitForLoginSettled.
    const syncThrowFlow = createProviderOAuthFlow({
      getModelsRuntime: () => {
        throw new Error('sync boom')
      },
      emitLoginEvent: () => undefined,
    })
    syncThrowFlow.loginProvider('openai')
    await syncThrowFlow.waitForLoginSettled('openai')
  })
})
