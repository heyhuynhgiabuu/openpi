import { describe, expect, it } from 'vitest'
import { matchRemoteRoute, REMOTE_ROUTES } from '../server/remote/allowlist'
import { pairRequestSchema } from '../server/remote/protocol'

describe('remote allowlist', () => {
  it('matches every declared route with its method', () => {
    for (const route of REMOTE_ROUTES) {
      const pattern = route.pattern
        .replace(/:id/u, '42')
        .replace(/:conversationId/u, '7')
        .replace(/:file/u, 'app-123.js')
        .replace(/:method/u, 'sessions.list')
        .replace(/:token/u, '11111111-1111-4111-8111-111111111111')
        .replace(/:ticket/u, 'abc123')
      const match = matchRemoteRoute(route.method, pattern)
      expect(match?.route.handler).toBe(route.handler)
    }
  })

  it('captures path parameters and rejects traversal/separators/control chars', () => {
    expect(matchRemoteRoute('POST', '/api/rpc/sessions.list')?.params.method).toBe('sessions.list')
    expect(matchRemoteRoute('POST', '/api/rpc/a%2Fb')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/files/export/..')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/files/export/.')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/files/export/a%0d%0ab')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/files/export/%09tab')).toBeNull()
    expect(matchRemoteRoute('GET', '/api/files/export/%007f')).toBeNull()
    expect(
      matchRemoteRoute('GET', `/api/files/export/${encodeURIComponent('durable://42')}`)
    ).toBeNull()
  })

  it('rejects all 21 removed legacy REST routes', () => {
    const removed: ReadonlyArray<readonly ['GET' | 'POST', string]> = [
      ['GET', '/api/workspaces'],
      ['GET', '/api/models'],
      ['GET', '/api/providers'],
      ['GET', '/api/session-list'],
      ['GET', '/api/session/abc123'],
      ['POST', '/api/session/prompt'],
      ['POST', '/api/session/steer'],
      ['POST', '/api/session/follow-up'],
      ['POST', '/api/session/abort'],
      ['POST', '/api/conversations'],
      ['POST', '/api/conversations/1/model'],
      ['GET', '/api/conversations/1/events'],
      ['POST', '/api/conversations/1/prompt'],
      ['POST', '/api/conversations/1/steer'],
      ['POST', '/api/conversations/1/follow-up'],
      ['POST', '/api/conversations/1/abort'],
      ['GET', '/api/turn-changes'],
      ['GET', '/api/gates'],
      ['POST', '/api/gates/g1/approve'],
      ['POST', '/api/gates/g1/deny'],
      ['GET', '/api/events'],
    ]
    for (const [method, routePath] of removed) {
      expect(matchRemoteRoute(method, routePath), `${method} ${routePath}`).toBeNull()
    }
  })

  it('denies non-allowlisted mutation surfaces by omission — 501, never a handler', () => {
    const forbidden = [
      ['GET', '/api/pair'],
      ['GET', '/api/nope'],
      ['GET', '/api'],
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
      ['GET', '/app.js'],
      ['GET', '/app.css'],
    ]
    for (const [method, routePath] of forbidden) {
      expect(matchRemoteRoute(method, routePath)).toBeNull()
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
    expect(
      pairRequestSchema.safeParse({ code: '123456', name: 'phone', admin: true }).success
    ).toBe(false)
  })
})
