import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { z } from 'zod'
import { hasControlChars } from './cliFlags'
import {
  enforceCfAccessHttp,
  enforceCfAccessUpgrade,
  normalizeCfAccessTeam,
  resolveCfAccessPair,
  sanitizeCfSubject,
  type CfAccessConfig,
  type CfAccessResult,
  type CfAccessVerifier,
} from './cfAccessConfig'

export {
  enforceCfAccessHttp,
  enforceCfAccessUpgrade,
  normalizeCfAccessTeam,
  resolveCfAccessPair,
  type CfAccessConfig,
  type CfAccessResult,
  type CfAccessVerifier,
}

const CF_ACCESS_HEADER = 'cf-access-jwt-assertion'
const MAX_JWT_BYTES = 8 * 1024
const MAX_KID_LENGTH = 256
const MAX_JWKS_BYTES = 256 * 1024
const DEFAULT_CLOCK_SKEW_SEC = 60
const DEFAULT_CACHE_TTL_MS = 30 * 60_000
const DEFAULT_MIN_REFRESH_INTERVAL_MS = 30_000
const DEFAULT_FETCH_TIMEOUT_MS = 5_000

const jwkSchema = z
  .object({
    kid: z.string().min(1).max(MAX_KID_LENGTH),
    kty: z.string().min(1),
    alg: z.string().optional(),
    use: z.string().optional(),
    n: z.string().min(1).optional(),
    e: z.string().min(1).optional(),
  })
  .passthrough()

const jwksResponseSchema = z.object({
  keys: z.array(jwkSchema).min(1),
})

const jwtHeaderSchema = z
  .object({
    alg: z.string(),
    kid: z.string().min(1).max(MAX_KID_LENGTH),
    crit: z.unknown().optional(),
  })
  .passthrough()

const jwtPayloadSchema = z
  .object({
    iss: z.string(),
    aud: z.union([z.string(), z.array(z.string())]),
    exp: z.number().finite(),
    nbf: z.number().finite().optional(),
    iat: z.number().finite().optional(),
    sub: z.string().min(1).max(256).optional(),
  })
  .passthrough()

type CfJwk = z.infer<typeof jwkSchema>

export interface CfAccessVerifierOptions {
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly clockSkewSec?: number
  readonly cacheTtlMs?: number
  readonly minRefreshIntervalMs?: number
  readonly fetchTimeoutMs?: number
}

function decodeBase64UrlJson(segment: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error('Invalid base64url segment')
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
}

function readJwtHeader(request: IncomingMessage): string | null {
  const raw = request.headers[CF_ACCESS_HEADER]
  if (typeof raw !== 'string') return null
  if (raw.length === 0 || Buffer.byteLength(raw, 'utf8') > MAX_JWT_BYTES) return null
  if (/[\s,]/.test(raw)) return null
  return raw
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    void response.body?.cancel().catch(() => undefined)
    throw new Error('JWKS response exceeds size limit')
  }
  if (!response.body) throw new Error('JWKS response body missing')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('JWKS response exceeds size limit')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function verifyJwkSignature(jwk: CfJwk, signingInput: string, signature: Buffer): boolean {
  if (jwk.kty !== 'RSA' || !jwk.n || !jwk.e) return false
  if (jwk.alg !== undefined && jwk.alg !== 'RS256') return false
  if (jwk.use !== undefined && jwk.use !== 'sig') return false
  try {
    const publicKey = createPublicKey({
      // SAFETY: `jwk` was schema-validated and narrowed to RSA (`kty`, `n`, `e`) above.
      key: jwk as unknown as JsonWebKey,
      format: 'jwk',
    })
    return cryptoVerify('RSA-SHA256', Buffer.from(signingInput, 'ascii'), publicKey, signature)
  } catch {
    return false
  }
}

export function createCfAccessVerifier(
  config: CfAccessConfig,
  options: CfAccessVerifierOptions = {}
): CfAccessVerifier {
  const team = normalizeCfAccessTeam(config.team)
  const aud = config.aud.trim()
  if (!aud || /\s/.test(aud) || hasControlChars(aud)) {
    throw new Error('cfAccessAud must be a non-empty token without control characters')
  }
  const issuer = `https://${team}`
  const certsUrl = `${issuer}/cdn-cgi/access/certs`
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const now = options.now ?? Date.now
  const clockSkewSec = options.clockSkewSec ?? DEFAULT_CLOCK_SKEW_SEC
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const minRefreshIntervalMs = options.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS
  const fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS

  let keysByKid = new Map<string, CfJwk>()
  let cacheExpiresAt = 0
  let lastFetchAttemptAt = 0
  let lastRefreshFailed = false
  let inFlight: Promise<boolean> | null = null

  const refreshKeys = async (force: boolean): Promise<boolean> => {
    const ts = now()
    if (inFlight) return inFlight
    if (!force && ts < cacheExpiresAt && keysByKid.size > 0) return true
    if (force && lastFetchAttemptAt > 0 && ts - lastFetchAttemptAt < minRefreshIntervalMs) {
      return !lastRefreshFailed && keysByKid.size > 0 && ts < cacheExpiresAt
    }
    lastFetchAttemptAt = ts
    inFlight = (async () => {
      try {
        const response = await fetchFn(certsUrl, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(fetchTimeoutMs),
        })
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          lastRefreshFailed = true
          return false
        }
        const text = await readBoundedText(response, MAX_JWKS_BYTES)
        const parsed = jwksResponseSchema.safeParse(JSON.parse(text))
        if (!parsed.success) {
          lastRefreshFailed = true
          return false
        }
        const next = new Map<string, CfJwk>()
        for (const key of parsed.data.keys) {
          const validAlg = key.alg === undefined || key.alg === 'RS256'
          const validUse = key.use === undefined || key.use === 'sig'
          if (key.kty === 'RSA' && key.n && key.e && validAlg && validUse) {
            next.set(key.kid, key)
          }
        }
        if (next.size === 0) {
          lastRefreshFailed = true
          return false
        }
        keysByKid = next
        cacheExpiresAt = now() + cacheTtlMs
        lastRefreshFailed = false
        return true
      } catch {
        lastRefreshFailed = true
        return false
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  return {
    team,
    issuer,
    async verifyRequest(request: IncomingMessage): Promise<CfAccessResult> {
      const token = readJwtHeader(request)
      if (!token) return { ok: false, status: 403, error: 'cf_access_invalid' }
      const parts = token.split('.')
      if (parts.length !== 3) return { ok: false, status: 403, error: 'cf_access_invalid' }
      const [headerPart, payloadPart, sigPart] = parts

      let header: z.infer<typeof jwtHeaderSchema>
      let payload: z.infer<typeof jwtPayloadSchema>
      try {
        const parsedHeader = jwtHeaderSchema.safeParse(decodeBase64UrlJson(headerPart))
        if (!parsedHeader.success) return { ok: false, status: 403, error: 'cf_access_invalid' }
        header = parsedHeader.data
        if (header.alg !== 'RS256' || header.crit !== undefined) {
          return { ok: false, status: 403, error: 'cf_access_invalid' }
        }
        const parsedPayload = jwtPayloadSchema.safeParse(decodeBase64UrlJson(payloadPart))
        if (!parsedPayload.success) return { ok: false, status: 403, error: 'cf_access_invalid' }
        payload = parsedPayload.data
      } catch {
        return { ok: false, status: 403, error: 'cf_access_invalid' }
      }

      if (payload.iss !== issuer) return { ok: false, status: 403, error: 'cf_access_invalid' }
      const audMatch = Array.isArray(payload.aud) ? payload.aud.includes(aud) : payload.aud === aud
      if (!audMatch) return { ok: false, status: 403, error: 'cf_access_invalid' }

      const nowSec = now() / 1000
      if (nowSec >= payload.exp + clockSkewSec) {
        return { ok: false, status: 403, error: 'cf_access_invalid' }
      }
      if (payload.nbf !== undefined && nowSec + clockSkewSec < payload.nbf) {
        return { ok: false, status: 403, error: 'cf_access_invalid' }
      }

      let jwk = now() < cacheExpiresAt ? keysByKid.get(header.kid) : undefined
      if (!jwk) {
        const hasValidCache = now() < cacheExpiresAt && keysByKid.size > 0
        const refreshed = await refreshKeys(hasValidCache)
        if (!refreshed && now() >= cacheExpiresAt) {
          return { ok: false, status: 503, error: 'cf_access_unavailable' }
        }
        jwk = keysByKid.get(header.kid)
        if (!jwk) {
          if (!refreshed) return { ok: false, status: 503, error: 'cf_access_unavailable' }
          return { ok: false, status: 403, error: 'cf_access_invalid' }
        }
      }

      if (!/^[A-Za-z0-9_-]+$/.test(sigPart)) {
        return { ok: false, status: 403, error: 'cf_access_invalid' }
      }
      const signature = Buffer.from(sigPart, 'base64url')
      const valid = verifyJwkSignature(jwk, `${headerPart}.${payloadPart}`, signature)
      if (!valid) return { ok: false, status: 403, error: 'cf_access_invalid' }
      const subject = sanitizeCfSubject(payload.sub)
      return subject !== undefined ? { ok: true, subject } : { ok: true }
    },
  }
}
