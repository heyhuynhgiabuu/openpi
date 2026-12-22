import { describe, expect, it } from 'vitest'
import { matchRemoteRoute, REMOTE_ROUTES } from '../electron/remote/allowlist'
import {
  gateDecisionSchema,
  pairRequestSchema,
  remoteAbortRequestSchema,
  remotePromptRequestSchema,
} from '../electron/remote/protocol'

describe('remote allowlist', () => {
  it('matches every declared route with its method', () => {
    for (const route of REMOTE_ROUTES) {
      const pattern = route.pattern
        .replace(/:id/u, 'test')
        .replace(/:file/u, 'app-123.js')
        .replace(/:method/u, 'sessions.list')
        .replace(/:token/u, '11111111-1111-4111-8111-111111111111')
      const match = matchRemoteRoute(route.method, pattern)
      expect(match?.route.handler).toBe(route.handler)
    }
  })

  it('captures path parameters', () => {
    const match = matchRemoteRoute('GET', '/api/session/abc123')
    expect(match?.params.id).toBe('abc123')

    const approve = matchRemoteRoute('POST', '/api/gates/gate%2Fslash/approve')
    expect(approve).toBeNull()
  })

  it('rejects traversal and control characters in captured segments', () => {
    expect(matchRemoteRoute('GET', '/api/session/..')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/session/.')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/session/a%0d%0ab')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/session/%09tab')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/session/%007f')).toBeNull()
  })

  it('denies wrong methods, unknown paths, and traversal — deny by default', () => {
    expect(matchRemoteRoute('GET', '/api/pair')).toBeNull()
    expect(matchRemoteRoute('POST', '/api/session-list')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/nope')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/session/a/b')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/session/')).toBeNull()
    expect(matchRemoteRoute('GET', '/api')).toBeNull()
  })

  it('denies non-allowlisted mutation surfaces by omission — 501, never a handler', () => {
    const forbidden = [
      ['POST', '/api/pair/begin'],
      ['POST', '/api/auth/set-key'],
      ['POST', '/api/pty/write'],
      ['POST', '/api/git/stage'],
      ['POST', '/api/git/commit'],
      ['POST', '/api/files/write'],
      ['POST', '/api/settings'],
      ['GET', '/api/settings'],
      ['POST', '/api/extensions/enable'],
      ['POST', '/api/files/preview/11111111-1111-4111-8111-111111111111'],
      ['GET', '/api/files/preview/a/b'],
      ['GET', '/api/files/preview/..'],
      ['POST', '/api/files/export/1'],
      ['GET', '/api/files/export/1/extra'],
      ['GET', '/api/files/export/..'],
      ['GET', '/app.js'],
      ['GET', '/app.css'],
    ]
    for (const [method, path] of forbidden) {
      expect(matchRemoteRoute(method, path)).toBeNull()
    }
    const exportMatch = matchRemoteRoute('GET', '/api/files/export/42')
    expect(exportMatch?.route.handler).toBe('files-export')
    expect(exportMatch?.route.auth).toBe('file-cookie')
    expect(exportMatch?.params.id).toBe('42')
  })
})

describe('remote protocol schemas', () => {
  it('accepts a well-formed pair request and rejects junk', () => {
    expect(pairRequestSchema.safeParse({ code: '123456', name: 'phone' }).success).toBe(true)
    expect(pairRequestSchema.safeParse({ code: '12345', name: 'phone' }).success).toBe(false)
    expect(pairRequestSchema.safeParse({ code: 'abcdef', name: 'phone' }).success).toBe(false)
    expect(pairRequestSchema.safeParse({ code: '123456', name: '' }).success).toBe(false)
    expect(pairRequestSchema.safeParse({ code: '123456', name: 'x'.repeat(65) }).success).toBe(
      false
    )
    // Unknown fields rejected, not passed through.
    expect(
      pairRequestSchema.safeParse({ code: '123456', name: 'phone', admin: true }).success
    ).toBe(false)
  })

  it('validates gate decisions, including the hunk payload', () => {
    expect(gateDecisionSchema.safeParse({ gateToken: 'a'.repeat(16) }).success).toBe(true)
    expect(
      gateDecisionSchema.safeParse({ gateToken: 'a'.repeat(16), approvedIndexes: [0, 2] }).success
    ).toBe(true)
    expect(gateDecisionSchema.safeParse({ gateToken: 'short' }).success).toBe(false)
    expect(
      gateDecisionSchema.safeParse({ gateToken: 'a'.repeat(16), approvedIndexes: [-1] }).success
    ).toBe(false)
  })

  it('validates Phase 9.4 prompt and abort request bodies strictly', () => {
    expect(remotePromptRequestSchema.safeParse({ text: '  run tests  ' }).success).toBe(true)
    expect(remotePromptRequestSchema.safeParse({ text: '   ' }).success).toBe(false)
    expect(remotePromptRequestSchema.safeParse({ text: 'x'.repeat(16_001) }).success).toBe(false)
    expect(remotePromptRequestSchema.safeParse({ text: 'ok', extra: 1 }).success).toBe(false)

    expect(remoteAbortRequestSchema.safeParse({}).success).toBe(true)
    expect(remoteAbortRequestSchema.safeParse({ force: true }).success).toBe(false)
  })
})
