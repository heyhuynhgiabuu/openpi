// @vitest-environment jsdom
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SystemMsg } from '../src/components/conversation/SystemMessage'
import { takeProviderLoginIntent } from '../src/lib/providerLoginIntent'

const message = {
  id: 'live-failure-1',
  role: 'system' as const,
  kind: 'extension' as const,
  text: 'model_error: OAuth refresh failed for anthropic: status=400 invalid_grant',
  done: true,
  authProvider: 'anthropic',
}

describe('expired-auth system card', () => {
  const containers: HTMLElement[] = []
  afterEach(() => {
    containers.splice(0).forEach((el) => el.remove())
    takeProviderLoginIntent()
  })

  it('shows a friendly message, a Sign in button, and collapsed details', () => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(() => <SystemMsg message={message} />, container)

    expect(container.textContent).toContain(
      'Your Anthropic sign-in has expired or was used by another app'
    )
    expect(container.querySelector('.system-msg-signin')).toBeTruthy()
    // Raw detail hidden until the Details toggle is opened.
    expect(container.querySelector('.system-msg-details')).toBeNull()
    expect(container.querySelector('.system-msg-toggle')?.getAttribute('aria-expanded')).toBe(
      'false'
    )
  })

  it('Sign in opens the provider flow for the tagged provider', () => {
    const spy = vi.fn()
    document.addEventListener('openpi:connect-provider', spy)
    try {
      const container = document.createElement('div')
      containers.push(container)
      document.body.append(container)
      render(() => <SystemMsg message={message} />, container)
      container.querySelector<HTMLButtonElement>('.system-msg-signin')?.click()
      expect(spy).toHaveBeenCalledTimes(1)
      expect(takeProviderLoginIntent()).toBe('anthropic')
    } finally {
      document.removeEventListener('openpi:connect-provider', spy)
    }
  })

  it('non-auth error cards render the raw text as before', () => {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <SystemMsg
          message={{
            id: 'x',
            role: 'system',
            kind: 'extension',
            text: 'model_error: 429 exhausted',
            done: true,
          }}
        />
      ),
      container
    )
    expect(container.textContent).toContain('model_error: 429 exhausted')
    expect(container.querySelector('.system-msg-signin')).toBeNull()
  })
})
