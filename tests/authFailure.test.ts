import { describe, expect, it } from 'vitest'

import { authExpiredProvider } from '../electron/pi/durable/authFailure'
import { projectLiveDoc } from '../electron/pi/durable/viewLiveProjection'

const OAUTH_DETAIL =
  'OAuth refresh failed for anthropic: Anthropic token refresh request failed ' +
  '(url=https://platform.claude.com/v1/oauth/token status=400 ' +
  'body={"error":"invalid_grant","error_description":"Refresh token not found or invalid"})'

describe('authExpiredProvider', () => {
  it('tags an invalid_grant refresh failure with the provider id', () => {
    expect(authExpiredProvider('model_error', OAUTH_DETAIL)).toBe('anthropic')
  })

  it('tags a 401 refresh failure even without an invalid_grant body', () => {
    expect(
      authExpiredProvider('model_error', 'OAuth refresh failed for openai: status=401 denied')
    ).toBe('openai')
  })

  it('captures hyphenated provider ids in full', () => {
    expect(
      authExpiredProvider(
        'model_error',
        'OAuth refresh failed for openai-codex: status=400 invalid_grant'
      )
    ).toBe('openai-codex')
    expect(
      authExpiredProvider(
        'model_error',
        'OAuth refresh failed for GitHub-Copilot: status=400 invalid_grant'
      )
    ).toBe('github-copilot')
  })

  it('leaves unrelated refresh errors and non-oauth failures untagged', () => {
    expect(
      authExpiredProvider('model_error', 'OAuth refresh failed for anthropic: network unreachable')
    ).toBeNull()
    expect(authExpiredProvider('model_error', '429 rate limited')).toBeNull()
    expect(authExpiredProvider('aborted', OAUTH_DETAIL)).toBeNull()
    expect(authExpiredProvider('model_error')).toBeNull()
  })
})

describe('projectLiveDoc runFailure auth classification', () => {
  it('carries authProvider on the wire and redacts secret-shaped detail', () => {
    const { live } = projectLiveDoc({
      'pi.live': {
        runFailure: {
          taskId: 1,
          reason: 'model_error',
          detail: `${OAUTH_DETAIL} token=ghp_${'a'.repeat(40)}`,
        },
      },
    })
    expect(live.runFailure?.authProvider).toBe('anthropic')
    expect(live.runFailure?.detail).toContain('[REDACTED]')
    expect(live.runFailure?.detail).not.toContain('ghp_')
  })

  it('passes non-auth failures through untagged and unredacted', () => {
    const { live } = projectLiveDoc({
      'pi.live': {
        runFailure: { taskId: 1, reason: 'model_error', detail: '429 exhausted' },
      },
    })
    expect(live.runFailure?.authProvider).toBeUndefined()
    expect(live.runFailure?.detail).toBe('429 exhausted')
  })
})
