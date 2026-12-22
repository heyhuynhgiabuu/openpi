import { generateKeyPairSync, sign } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import {
  createCfAccessVerifier,
  normalizeCfAccessTeam,
  resolveCfAccessPair,
} from '../daemon/cfAccess'

const keys1 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keys2 = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pubJwk1 = {
  ...keys1.publicKey.export({ format: 'jwk' }),
  kid: 'k1',
  alg: 'RS256',
  use: 'sig',
}
const pubJwk2 = {
  ...keys2.publicKey.export({ format: 'jwk' }),
  kid: 'k2',
  alg: 'RS256',
  use: 'sig',
}

function makeJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey = keys1.privateKey,
  algOverride?: 'none' | 'hmac'
): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const input = `${h}.${p}`
  if (algOverride === 'none') return `${input}.`
  if (algOverride === 'hmac') return `${input}.${Buffer.from('fake-hs256').toString('base64url')}`
  const sig = sign('RSA-SHA256', Buffer.from(input, 'ascii'), privateKey).toString('base64url')
  return `${input}.${sig}`
}

function mockReq(token?: string | string[]): IncomingMessage {
  // SAFETY: `verifyRequest` reads only `request.headers['cf-access-jwt-assertion']`.
  return {
    headers: token === undefined ? {} : { 'cf-access-jwt-assertion': token },
  } as unknown as IncomingMessage
}

describe('daemon/cfAccess verifier', () => {
  it('normalizes team domains and rejects SSRF, control chars, or half-configured pairs', () => {
    expect(normalizeCfAccessTeam('MyTeam')).toBe('myteam.cloudflareaccess.com')
    expect(normalizeCfAccessTeam('myteam.cloudflareaccess.com')).toBe('myteam.cloudflareaccess.com')
    for (const bad of [
      '',
      'https://myteam.cloudflareaccess.com',
      'myteam.evil.com',
      'myteam.cloudflareaccess.com:8443',
      'myteam.cloudflareaccess.com/cdn-cgi',
      'bad team',
    ]) {
      expect(() => normalizeCfAccessTeam(bad)).toThrow()
    }
    expect(resolveCfAccessPair(undefined, undefined)).toBeUndefined()
    expect(() => resolveCfAccessPair('myteam', undefined)).toThrow(/both/i)
    expect(() => resolveCfAccessPair(undefined, 'aud-1')).toThrow(/both/i)
    expect(() => resolveCfAccessPair('myteam', 'bad\naud')).toThrow(/control/i)
    expect(() => createCfAccessVerifier({ team: 'myteam', aud: 'bad\u0000aud' })).toThrow(
      /control/i
    )
    expect(resolveCfAccessPair('myteam', 'aud-1')).toEqual({
      team: 'myteam.cloudflareaccess.com',
      aud: 'aud-1',
    })
  })

  it('verifies RS256 claims, skew, key rotation, coalescing, alg/use filter, and size cap', async () => {
    let clockMs = 1_700_000_000_000
    const nowSec = Math.floor(clockMs / 1000)
    let jwksBody = JSON.stringify({
      keys: [
        pubJwk1,
        // Same kid with disallowed alg/use must never overwrite valid pubJwk1.
        { ...pubJwk2, kid: 'k1', alg: 'ES256' },
        { ...pubJwk2, kid: 'k1', use: 'enc' },
      ],
    })
    let failFetch = false
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error')
      if (failFetch) throw new Error('network down')
      return new Response(jwksBody, { status: 200 })
    })
    const verifier = createCfAccessVerifier(
      { team: 'myteam', aud: 'aud-expected' },
      { fetchImpl: fetchMock, now: () => clockMs, minRefreshIntervalMs: 30_000 }
    )

    const validJwt = makeJwt(
      { alg: 'RS256', kid: 'k1' },
      { iss: verifier.issuer, aud: ['other', 'aud-expected'], exp: nowSec + 300, nbf: nowSec - 10 }
    )
    const [r1, r2] = await Promise.all([
      verifier.verifyRequest(mockReq(validJwt)),
      verifier.verifyRequest(mockReq(validJwt)),
    ])
    expect(r1).toEqual({ ok: true })
    expect(r2).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Skew tolerance: exp 59s ago OK; 61s ago rejected.
    expect(
      (
        await verifier.verifyRequest(
          mockReq(
            makeJwt(
              { alg: 'RS256', kid: 'k1' },
              { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec - 59 }
            )
          )
        )
      ).ok
    ).toBe(true)
    expect(
      await verifier.verifyRequest(
        mockReq(
          makeJwt(
            { alg: 'RS256', kid: 'k1' },
            { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec - 61 }
          )
        )
      )
    ).toEqual({ ok: false, status: 403, error: 'cf_access_invalid' })

    for (const badReq of [
      mockReq(undefined),
      mockReq(['a', 'b']),
      mockReq('x'.repeat(8193)),
      mockReq(
        makeJwt(
          { alg: 'none', kid: 'k1' },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60 },
          undefined,
          'none'
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'HS256', kid: 'k1' },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60 },
          undefined,
          'hmac'
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1', crit: ['exp'] },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60 }
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1' },
          { iss: 'https://evil.cloudflareaccess.com', aud: 'aud-expected', exp: nowSec + 60 }
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1' },
          { iss: verifier.issuer, aud: ['wrong'], exp: nowSec + 60 }
        )
      ),
      mockReq(
        makeJwt(
          { alg: 'RS256', kid: 'k1' },
          { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 60, nbf: nowSec + 120 }
        )
      ),
    ]) {
      expect(await verifier.verifyRequest(badReq)).toEqual({
        ok: false,
        status: 403,
        error: 'cf_access_invalid',
      })
    }

    // Unknown kid inside minRefreshIntervalMs does NOT refetch; after 30s it rotates to k2.
    jwksBody = JSON.stringify({ keys: [pubJwk2] })
    const k2Jwt = makeJwt(
      { alg: 'RS256', kid: 'k2' },
      { iss: verifier.issuer, aud: 'aud-expected', exp: nowSec + 300 },
      keys2.privateKey
    )
    expect(await verifier.verifyRequest(mockReq(k2Jwt))).toEqual({
      ok: false,
      status: 403,
      error: 'cf_access_invalid',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    clockMs += 31_000
    expect(await verifier.verifyRequest(mockReq(k2Jwt))).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Unknown kid while cache is still valid: failed refresh returns 503 (even inside 30s backoff)
    // while already-cached k2 remains valid.
    failFetch = true
    clockMs += 31_000
    const k3Jwt = makeJwt(
      { alg: 'RS256', kid: 'k3' },
      { iss: verifier.issuer, aud: 'aud-expected', exp: Math.floor(clockMs / 1000) + 300 },
      keys1.privateKey
    )
    expect(await verifier.verifyRequest(mockReq(k3Jwt))).toEqual({
      ok: false,
      status: 503,
      error: 'cf_access_unavailable',
    })
    expect(await verifier.verifyRequest(mockReq(k3Jwt))).toEqual({
      ok: false,
      status: 503,
      error: 'cf_access_unavailable',
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(
      await verifier.verifyRequest(
        mockReq(
          makeJwt(
            { alg: 'RS256', kid: 'k2' },
            { iss: verifier.issuer, aud: 'aud-expected', exp: Math.floor(clockMs / 1000) + 300 },
            keys2.privateKey
          )
        )
      )
    ).toEqual({ ok: true })
    failFetch = false

    // Oversized JWKS body fails closed with 503 once cache expires.
    jwksBody = 'x'.repeat(256 * 1024 + 64)
    clockMs += 31 * 60_000
    const freshK2 = makeJwt(
      { alg: 'RS256', kid: 'k2' },
      { iss: verifier.issuer, aud: 'aud-expected', exp: Math.floor(clockMs / 1000) + 300 },
      keys2.privateKey
    )
    expect(await verifier.verifyRequest(mockReq(freshK2))).toEqual({
      ok: false,
      status: 503,
      error: 'cf_access_unavailable',
    })

    // Unreachable JWKS fails closed with 503.
    failFetch = true
    clockMs += 31_000
    expect(await verifier.verifyRequest(mockReq(freshK2))).toEqual({
      ok: false,
      status: 503,
      error: 'cf_access_unavailable',
    })
  })
})
