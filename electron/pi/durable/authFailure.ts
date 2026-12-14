/**
 * authFailure.ts — classifies OAuth-refresh failures out of a runFailure
 * reason/detail pair into a typed `authProvider` tag the renderer can act on.
 *
 * A dead refresh token (rotated by the pi CLI, revoked, expired) surfaces from
 * pi-ai as `model_error` with a detail like
 * "OAuth refresh failed for anthropic: … status=400 … invalid_grant". Matching
 * here — in main, at the live-doc projection boundary — lets the wire schema
 * carry a field instead of making the renderer string-match.
 */

const REFRESH_FAILURE = /oauth refresh failed for ([a-z0-9][a-z0-9_-]*)/i
const DEAD_GRANT = /invalid_grant/i
const AUTH_HTTP_STATUS = /\bstatus[=:\s]+40[01]\b/i

/**
 * Returns the provider id when the failure is a dead OAuth refresh token,
 * else null. `invalid_grant` alone is decisive; a bare 400/401 only counts
 * when the detail is clearly a token-refresh failure.
 */
export function authExpiredProvider(reason: string, detail?: string): string | null {
  if (reason !== 'model_error' || !detail) return null
  const refresh = REFRESH_FAILURE.exec(detail)
  if (!refresh?.[1]) return null
  if (!DEAD_GRANT.test(detail) && !AUTH_HTTP_STATUS.test(detail)) return null
  return refresh[1].toLowerCase()
}
