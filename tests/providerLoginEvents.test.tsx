// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SUBSCRIPTION_PROVIDERS,
  type LoginPhase,
} from '../src/components/providers/providerHelpers'
import { handleProviderLoginEvent } from '../src/components/providers/providerLoginEvents'
import { SubscriptionProviderRow } from '../src/components/providers/SubscriptionProviderRow'
import type { ProviderLoginEvent } from '../src/lib/ipc'

function dispatch(initial: LoginPhase, event: ProviderLoginEvent): LoginPhase {
  let state: LoginPhase = initial
  handleProviderLoginEvent({
    event,
    setLoginPhase: (updater) => {
      state = typeof updater === 'function' ? updater(state) : updater
    },
    setPromptInput: () => undefined,
    focusPromptInput: () => undefined,
    onConnected: () => undefined,
    loadProviders: () => undefined,
  })
  return state
}

describe('handleProviderLoginEvent & SubscriptionProviderRow', () => {
  afterEach(cleanup)

  it('preserves authUrl/authInstructions/deviceCode across prompt and progress, clears on select, ignores idle', () => {
    const start: LoginPhase = { phase: 'connecting', providerId: 'anthropic', message: 'Starting' }

    const afterAuth = dispatch(start, {
      type: 'auth',
      url: 'https://claude.ai/oauth/authorize?s=1',
      instructions: 'Paste code if needed',
    })
    const afterPrompt = dispatch(afterAuth, {
      type: 'prompt',
      message: 'Paste code:',
      placeholder: 'code#state',
    })
    expect(afterPrompt).toEqual({
      phase: 'prompting',
      providerId: 'anthropic',
      message: 'Paste code:',
      placeholder: 'code#state',
      allowEmpty: undefined,
      authUrl: 'https://claude.ai/oauth/authorize?s=1',
      authInstructions: 'Paste code if needed',
    })

    const afterProgress = dispatch(afterPrompt, {
      type: 'progress',
      message: 'Exchanging code…',
    })
    expect(afterProgress).toEqual({
      phase: 'connecting',
      providerId: 'anthropic',
      message: 'Exchanging code…',
      authUrl: 'https://claude.ai/oauth/authorize?s=1',
      authInstructions: 'Paste code if needed',
    })

    const afterDevice = dispatch(start, {
      type: 'device_code',
      verificationUri: 'https://example.com/device',
      userCode: 'XY1234',
    })
    const afterDevicePrompt = dispatch(afterDevice, {
      type: 'prompt',
      message: 'Optional note',
      allowEmpty: true,
    })
    expect(afterDevicePrompt).toMatchObject({
      phase: 'prompting',
      authUrl: 'https://example.com/device',
      deviceCode: 'XY1234',
    })

    const afterSelect = dispatch(afterDevicePrompt, {
      type: 'select',
      message: 'Pick method',
      options: [{ id: 'browser', label: 'Browser' }],
    })
    expect(afterSelect).toEqual({
      phase: 'selecting',
      providerId: 'anthropic',
      message: 'Pick method',
      options: [{ id: 'browser', label: 'Browser' }],
    })

    const afterSelectProgress = dispatch(afterSelect, {
      type: 'progress',
      message: 'Waiting for choice…',
    })
    expect(afterSelectProgress).toEqual({
      phase: 'selecting',
      providerId: 'anthropic',
      message: 'Waiting for choice…',
      options: [{ id: 'browser', label: 'Browser' }],
    })

    const afterIdle = dispatch(
      { phase: 'idle' },
      { type: 'auth', url: 'https://claude.ai/oauth/late' }
    )
    expect(afterIdle).toEqual({ phase: 'idle' })
  })

  it('shows Open in browser, URL, and Cancel during prompting and guards Enter against blank required input', () => {
    const openExternal = vi.fn(async () => undefined)
    Object.assign(window, { openpi: { openExternal } })
    const onCancelLogin = vi.fn()
    const onResolvePrompt = vi.fn()
    const anthropic = SUBSCRIPTION_PROVIDERS[0]

    render(() => (
      <SubscriptionProviderRow
        provider={anthropic}
        providers={[]}
        loginPhase={{
          phase: 'prompting',
          providerId: 'anthropic',
          message: 'Paste code:',
          placeholder: 'code#state',
          authUrl: 'https://claude.ai/oauth/authorize?state=xyz',
          authInstructions: 'Complete login in your browser.',
        }}
        promptInput="   "
        onPromptInput={() => undefined}
        onPromptRef={() => undefined}
        onLogin={() => undefined}
        onCancelLogin={onCancelLogin}
        onLogout={() => undefined}
        onResolvePrompt={onResolvePrompt}
        onSelectOption={() => undefined}
        onDismissError={() => undefined}
      />
    ))

    expect(screen.getByText('https://claude.ai/oauth/authorize?state=xyz')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }))
    expect(openExternal).toHaveBeenCalledWith('https://claude.ai/oauth/authorize?state=xyz')

    const input = screen.getByPlaceholderText('code#state')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onResolvePrompt).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancelLogin).toHaveBeenCalledWith('anthropic')
  })

  it('renders non-hyphenated device code and allows blank Enter when allowEmpty is true', () => {
    const onResolvePrompt = vi.fn()
    const copilot = SUBSCRIPTION_PROVIDERS[2]

    render(() => (
      <SubscriptionProviderRow
        provider={copilot}
        providers={[]}
        loginPhase={{
          phase: 'prompting',
          providerId: 'github-copilot',
          message: 'GitHub Enterprise domain',
          placeholder: 'company.ghe.com',
          allowEmpty: true,
          authUrl: 'https://github.com/login/device',
          deviceCode: 'A1B2C3D4',
        }}
        promptInput=""
        onPromptInput={() => undefined}
        onPromptRef={() => undefined}
        onLogin={() => undefined}
        onCancelLogin={() => undefined}
        onLogout={() => undefined}
        onResolvePrompt={onResolvePrompt}
        onSelectOption={() => undefined}
        onDismissError={() => undefined}
      />
    ))

    expect(screen.getByText('A1B2C3D4')).toBeTruthy()
    fireEvent.keyDown(screen.getByPlaceholderText('company.ghe.com'), { key: 'Enter' })
    expect(onResolvePrompt).toHaveBeenCalledWith('github-copilot')
  })

  it('shows clickable Sign in instead of stuck Signing in spinner when login phase is error', () => {
    const onLogin = vi.fn()
    const anthropic = SUBSCRIPTION_PROVIDERS[0]

    render(() => (
      <SubscriptionProviderRow
        provider={anthropic}
        providers={[]}
        loginPhase={{
          phase: 'error',
          providerId: 'anthropic',
          message: 'Rate limited by provider.',
        }}
        promptInput=""
        onPromptInput={() => undefined}
        onPromptRef={() => undefined}
        onLogin={onLogin}
        onCancelLogin={() => undefined}
        onLogout={() => undefined}
        onResolvePrompt={() => undefined}
        onSelectOption={() => undefined}
        onDismissError={() => undefined}
      />
    ))

    const signInBtn = screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement
    expect(signInBtn.disabled).toBe(false)
    expect(screen.queryByText('Signing in…')).toBeNull()
    expect(screen.getByText('Rate limited by provider.')).toBeTruthy()
    fireEvent.click(signInBtn)
    expect(onLogin).toHaveBeenCalledWith('anthropic')
  })
})
