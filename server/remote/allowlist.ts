/**
 * remote/allowlist — the P0 security contract.
 *
 * Every remote request is matched against this table BEFORE anything else
 * happens. A method+path that does not match returns 501, never a silent ok.
 * Adding a route here is a security decision: read-only and gate-approval
 * only, per docs/decisions/2026-09-16-remote-monitoring-p0-design.md.
 *
 * Pattern segments starting with ':' capture one path segment. `auth` says
 * which credential the endpoint accepts: the one-time pairing code ('pairing')
 * or a paired device's bearer token ('bearer').
 */

import { parseDurableSessionPath } from '../session/durablePath'

export type RemoteHandlerId =
  | 'pair'
  | 'health'
  | 'capabilities'
  | 'workspaces'
  | 'models'
  | 'providers'
  | 'session-list'
  | 'session'
  | 'session-prompt'
  | 'session-steer'
  | 'session-follow-up'
  | 'session-abort'
  | 'conversation-create'
  | 'conversation-model'
  | 'conversation-events'
  | 'conversation-prompt'
  | 'conversation-steer'
  | 'conversation-follow-up'
  | 'conversation-abort'
  | 'turn-changes'
  | 'gates'
  | 'gate-approve'
  | 'gate-deny'
  | 'events'
  | 'events-v1'
  | 'shell'
  | 'web-asset'
  | 'rpc'
  | 'file-session'
  | 'file-logout'
  | 'files'
  | 'files-preview'
  | 'files-attachment'
  | 'files-artifact'
  | 'files-export'
  | 'pty-ticket'
  | 'upload-ticket'
  | 'upload-put'
  | 'attachment-ticket'
  | 'attachment-put'

export interface RemoteRoute {
  method: 'GET' | 'POST' | 'PUT' | 'HEAD'
  pattern: string
  handler: RemoteHandlerId
  /**
   * 'pairing' = one-time pairing code, 'bearer' = paired device token,
   * 'file-cookie' = opaque short-TTL `/api/files/` cookie bound to deviceId,
   * 'upload-ticket' = single-use short-TTL upload ticket in path,
   * 'none' = public static shell / cookie clear.
   */
  auth: 'pairing' | 'bearer' | 'file-cookie' | 'upload-ticket' | 'none'
}

export const REMOTE_ROUTES: readonly RemoteRoute[] = [
  { method: 'POST', pattern: '/api/pair', handler: 'pair', auth: 'pairing' },
  // Web UI shell: fixed public files served from out/renderer without a token —
  // every route that carries data stays bearer-gated. Never a request-derived
  // filesystem path (see daemon/webUi.ts).
  { method: 'GET', pattern: '/', handler: 'shell', auth: 'none' },
  { method: 'GET', pattern: '/index.html', handler: 'shell', auth: 'none' },
  { method: 'GET', pattern: '/favicon.ico', handler: 'web-asset', auth: 'none' },
  { method: 'GET', pattern: '/favicon.svg', handler: 'web-asset', auth: 'none' },
  { method: 'GET', pattern: '/apple-touch-icon.png', handler: 'web-asset', auth: 'none' },
  { method: 'GET', pattern: '/icon-192.png', handler: 'web-asset', auth: 'none' },
  { method: 'GET', pattern: '/icon-512.png', handler: 'web-asset', auth: 'none' },
  { method: 'GET', pattern: '/manifest.webmanifest', handler: 'web-asset', auth: 'none' },
  { method: 'GET', pattern: '/assets/:file', handler: 'web-asset', auth: 'none' },
  { method: 'POST', pattern: '/api/rpc/:method', handler: 'rpc', auth: 'bearer' },
  { method: 'POST', pattern: '/api/files/session', handler: 'file-session', auth: 'bearer' },
  { method: 'POST', pattern: '/api/files/logout', handler: 'file-logout', auth: 'none' },
  { method: 'GET', pattern: '/api/files', handler: 'files', auth: 'file-cookie' },
  { method: 'HEAD', pattern: '/api/files', handler: 'files', auth: 'file-cookie' },
  {
    method: 'GET',
    pattern: '/api/files/preview/:token',
    handler: 'files-preview',
    auth: 'file-cookie',
  },
  {
    method: 'GET',
    pattern: '/api/files/attachment/:conversationId/:id',
    handler: 'files-attachment',
    auth: 'file-cookie',
  },
  {
    method: 'HEAD',
    pattern: '/api/files/attachment/:conversationId/:id',
    handler: 'files-attachment',
    auth: 'file-cookie',
  },
  {
    method: 'GET',
    pattern: '/api/files/artifact/:id',
    handler: 'files-artifact',
    auth: 'file-cookie',
  },
  {
    method: 'GET',
    pattern: '/api/files/export/:id',
    handler: 'files-export',
    auth: 'file-cookie',
  },
  { method: 'POST', pattern: '/api/pty/ticket', handler: 'pty-ticket', auth: 'bearer' },
  { method: 'POST', pattern: '/api/uploads/ticket', handler: 'upload-ticket', auth: 'bearer' },
  { method: 'PUT', pattern: '/api/uploads/:ticket', handler: 'upload-put', auth: 'upload-ticket' },
  {
    method: 'POST',
    pattern: '/api/attachments/ticket',
    handler: 'attachment-ticket',
    auth: 'bearer',
  },
  {
    method: 'PUT',
    pattern: '/api/attachments/:ticket',
    handler: 'attachment-put',
    auth: 'upload-ticket',
  },
  { method: 'GET', pattern: '/api/health', handler: 'health', auth: 'bearer' },
  { method: 'GET', pattern: '/api/capabilities', handler: 'capabilities', auth: 'bearer' },
  { method: 'GET', pattern: '/api/workspaces', handler: 'workspaces', auth: 'bearer' },
  { method: 'GET', pattern: '/api/models', handler: 'models', auth: 'bearer' },
  { method: 'GET', pattern: '/api/providers', handler: 'providers', auth: 'bearer' },
  { method: 'GET', pattern: '/api/session-list', handler: 'session-list', auth: 'bearer' },
  { method: 'GET', pattern: '/api/session/:id', handler: 'session', auth: 'bearer' },
  { method: 'POST', pattern: '/api/session/prompt', handler: 'session-prompt', auth: 'bearer' },
  { method: 'POST', pattern: '/api/session/steer', handler: 'session-steer', auth: 'bearer' },
  {
    method: 'POST',
    pattern: '/api/session/follow-up',
    handler: 'session-follow-up',
    auth: 'bearer',
  },
  { method: 'POST', pattern: '/api/session/abort', handler: 'session-abort', auth: 'bearer' },
  {
    method: 'POST',
    pattern: '/api/conversations',
    handler: 'conversation-create',
    auth: 'bearer',
  },
  {
    method: 'POST',
    pattern: '/api/conversations/:id/model',
    handler: 'conversation-model',
    auth: 'bearer',
  },
  {
    method: 'GET',
    pattern: '/api/conversations/:id/events',
    handler: 'conversation-events',
    auth: 'bearer',
  },
  {
    method: 'POST',
    pattern: '/api/conversations/:id/prompt',
    handler: 'conversation-prompt',
    auth: 'bearer',
  },
  {
    method: 'POST',
    pattern: '/api/conversations/:id/steer',
    handler: 'conversation-steer',
    auth: 'bearer',
  },
  {
    method: 'POST',
    pattern: '/api/conversations/:id/follow-up',
    handler: 'conversation-follow-up',
    auth: 'bearer',
  },
  {
    method: 'POST',
    pattern: '/api/conversations/:id/abort',
    handler: 'conversation-abort',
    auth: 'bearer',
  },
  { method: 'GET', pattern: '/api/turn-changes', handler: 'turn-changes', auth: 'bearer' },
  { method: 'GET', pattern: '/api/gates', handler: 'gates', auth: 'bearer' },
  { method: 'POST', pattern: '/api/gates/:id/approve', handler: 'gate-approve', auth: 'bearer' },
  { method: 'POST', pattern: '/api/gates/:id/deny', handler: 'gate-deny', auth: 'bearer' },
  { method: 'GET', pattern: '/api/events', handler: 'events', auth: 'bearer' },
  { method: 'GET', pattern: '/api/v1/events', handler: 'events-v1', auth: 'bearer' },
]

export interface RemoteRouteMatch {
  route: RemoteRoute
  params: Record<string, string>
}

/**
 * Matches a request against the allowlist. Null means "not allowlisted" — the
 * caller must answer 501 without touching any handler.
 */
export function matchRemoteRoute(method: string, pathname: string): RemoteRouteMatch | null {
  const requestSegments = pathname.split('/').filter((segment) => segment.length > 0)
  for (const route of REMOTE_ROUTES) {
    if (route.method !== method) continue
    const params = matchPattern(route.pattern, requestSegments)
    if (params) return { route, params }
  }
  return null
}

function matchPattern(pattern: string, requestSegments: string[]): Record<string, string> | null {
  const patternSegments = pattern.split('/').filter((segment) => segment.length > 0)
  if (patternSegments.length !== requestSegments.length) return null

  const params: Record<string, string> = {}
  for (let index = 0; index < patternSegments.length; index++) {
    const expected = patternSegments[index]
    const actual = requestSegments[index]
    if (expected.startsWith(':')) {
      const decoded = decodeSegment(actual)
      if (decoded === null || decoded === '') return null
      params[expected.slice(1)] = decoded
      continue
    }
    if (expected !== actual) return null
  }
  return params
}

function decodeSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment)
    // A captured segment stays an opaque id: never traversal, never a control
    // character (log injection), never a separator. Callers must also treat it
    // as final — no re-decoding, and no path.join before authorization.
    if (decoded === '' || decoded === '.' || decoded === '..') return null
    for (const char of decoded) {
      const codePoint = char.codePointAt(0) ?? 0
      if (codePoint < 0x20 || codePoint === 0x7f) return null
    }
    // Canonical durable session URIs (`durable://<positive-int>`) carry `://` when URL-decoded;
    // permit strictly that exact syntax while rejecting every other separator or traversal.
    if (parseDurableSessionPath(decoded) !== null) return decoded
    if (decoded.includes('/') || decoded.includes('\\')) return null
    return decoded
  } catch {
    return null
  }
}
