import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { respond, writeUpgradeRejection } from '../server/remote/serverHttp'
import { hasControlChars } from './cliFlags'

const CF_DOMAIN_SUFFIX = '.cloudflareaccess.com'
const TEAM_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export interface CfAccessConfig {
  readonly team: string
  readonly aud: string
}

export type CfAccessResult =
  | { readonly ok: true; readonly subject?: string }
  | { readonly ok: false; readonly status: 403; readonly error: 'cf_access_invalid' }
  | { readonly ok: false; readonly status: 503; readonly error: 'cf_access_unavailable' }

export function sanitizeCfSubject(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f)
    if (!isControl && !/\s/.test(ch)) out += ch
  }
  const cleaned = out.slice(0, 256)
  return cleaned.length > 0 ? cleaned : undefined
}

export interface CfAccessVerifier {
  readonly team: string
  readonly issuer: string
  verifyRequest(request: IncomingMessage): Promise<CfAccessResult>
}

/**
 * Normalizes a Cloudflare Access team slug or `<team>.cloudflareaccess.com` hostname.
 * Rejects URLs, ports, paths, whitespace, and arbitrary domains so JWKS fetches cannot be SSRF'd.
 */
export function normalizeCfAccessTeam(raw: string): string {
  const lower = raw.trim().toLowerCase()
  if (!lower) throw new Error('cfAccessTeam must not be empty')
  if (lower.includes('://') || /[/?#@:\\\s]/.test(lower)) {
    throw new Error(
      `Invalid cfAccessTeam "${raw}": expected a team slug or <team>.cloudflareaccess.com`
    )
  }
  const slug = lower.endsWith(CF_DOMAIN_SUFFIX) ? lower.slice(0, -CF_DOMAIN_SUFFIX.length) : lower
  if (!TEAM_SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid cfAccessTeam "${raw}": expected a team slug or <team>.cloudflareaccess.com`
    )
  }
  return `${slug}${CF_DOMAIN_SUFFIX}`
}

export function resolveCfAccessPair(
  rawTeam: string | undefined,
  rawAud: string | undefined
): CfAccessConfig | undefined {
  const hasTeam = rawTeam !== undefined && rawTeam.trim().length > 0
  const hasAud = rawAud !== undefined && rawAud.trim().length > 0
  if (!hasTeam && !hasAud) return undefined
  if (!hasTeam || !hasAud) {
    throw new Error('cfAccessTeam and cfAccessAud must both be set together')
  }
  const aud = rawAud.trim()
  if (/\s/.test(aud) || hasControlChars(aud)) {
    throw new Error('cfAccessAud must not contain whitespace or control characters')
  }
  return { team: normalizeCfAccessTeam(rawTeam), aud }
}

export async function enforceCfAccessHttp(
  verifier: CfAccessVerifier | undefined,
  request: IncomingMessage,
  response: ServerResponse
): Promise<Extract<CfAccessResult, { readonly ok: true }> | null> {
  if (!verifier) return { ok: true }
  const check = await verifier.verifyRequest(request)
  if (check.ok) return check
  respond(response, check.status, { error: check.error }, { closeConnection: true })
  return null
}

export async function enforceCfAccessUpgrade(
  verifier: CfAccessVerifier | undefined,
  request: IncomingMessage,
  socket: Duplex
): Promise<boolean> {
  if (!verifier) return true
  const check = await verifier.verifyRequest(request)
  if (check.ok) return !socket.destroyed
  const reason = check.status === 503 ? 'Service Unavailable' : 'Forbidden'
  writeUpgradeRejection(socket, check.status, reason)
  return false
}
