import { describe, expect, it } from 'vitest'

import {
  buildAgentNavRequest,
  checkAgentNavigation,
  interpretAgentNavResponse,
} from '../electron/services/browser/agentPolicy'

describe('checkAgentNavigation', () => {
  it('allows loopback variants without a grant', () => {
    for (const url of [
      'localhost:5173/app',
      'http://localhost:5173',
      'http://127.0.0.1:8080/x',
      'http://127.1.2.3/',
      'http://[::1]:3000/',
      'https://dev.localhost/',
    ]) {
      expect(checkAgentNavigation(url, new Set()).type).toBe('allow')
    }
  })

  it('asks for plain http(s) origins and decoy lookalikes', () => {
    const verdict = checkAgentNavigation('https://localhost.evil.com/x', new Set())
    expect(verdict).toEqual({
      type: 'ask',
      url: 'https://localhost.evil.com/x',
      origin: 'https://localhost.evil.com',
    })
    expect(checkAgentNavigation('example.com', new Set()).type).toBe('ask')
    // WHATWG URL parsing canonicalizes '2130706433' to 127.0.0.1 (real loopback → allow),
    // but '010.0.0.1' parses octal to 8.0.0.1 — not loopback, so it must ask.
    expect(checkAgentNavigation('http://010.0.0.1/', new Set()).type).toBe('ask')
  })

  it('allows origins already granted for the conversation', () => {
    const grants = new Set(['https://example.com'])
    expect(checkAgentNavigation('https://example.com/path?q=1', grants).type).toBe('allow')
    expect(checkAgentNavigation('https://other.com/', grants).type).toBe('ask')
  })

  it('blocks non-http(s) schemes, userinfo and empty input before asking', () => {
    const no = new Set<string>()
    expect(checkAgentNavigation('file:///etc/passwd', no).type).toBe('block')
    expect(checkAgentNavigation('javascript:alert(1)', no).type).toBe('block')
    expect(checkAgentNavigation('https://user:pw@localhost/x', no).type).toBe('block')
    expect(checkAgentNavigation('   ', no).type).toBe('block')
  })
})

describe('agent navigation ask', () => {
  it('builds a 3-way select for the origin', () => {
    const req = buildAgentNavRequest('r-1', 'https://example.com')
    expect(req).toEqual({
      id: 'r-1',
      method: 'select',
      title: 'Allow the agent to open https://example.com?',
      options: ['Allow once', 'Allow for this conversation', 'Deny'],
    })
  })

  it('maps the select response to a grant', () => {
    expect(interpretAgentNavResponse({ id: 'r', value: 'Allow once' })).toBe('allow-once')
    expect(interpretAgentNavResponse({ id: 'r', value: 'Allow for this conversation' })).toBe(
      'allow-conversation'
    )
    expect(interpretAgentNavResponse({ id: 'r', value: 'Deny' })).toBe('deny')
    expect(interpretAgentNavResponse({ id: 'r', cancelled: true })).toBe('deny')
    expect(interpretAgentNavResponse({ id: 'r' })).toBe('deny')
    expect(interpretAgentNavResponse({ id: 'r', value: 'bogus' })).toBe('deny')
  })
})
