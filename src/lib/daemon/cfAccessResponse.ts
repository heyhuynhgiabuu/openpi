import { z } from 'zod'

const errorCodeEnvelopeSchema = z.object({
  error: z.string().optional(),
})

export const CF_ACCESS_EXPIRED_MESSAGE =
  'Cloudflare Access session expired. Reload to sign in again.'

/** Detects both browser `opaqueredirect` and Node/undici raw `3xx` responses when `redirect: 'manual'` is set. */
export function isCfAccessRedirect(response: Response): boolean {
  return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)
}

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const raw: unknown = await response.clone().json()
    const parsed = errorCodeEnvelopeSchema.safeParse(raw)
    return parsed.success ? (parsed.data.error ?? null) : null
  } catch {
    return null
  }
}

export async function isCfAccessInvalidResponse(response: Response): Promise<boolean> {
  if (isCfAccessRedirect(response)) return true
  if (response.status !== 403 && response.status !== 401) return false
  return (await readErrorCode(response)) === 'cf_access_invalid'
}

/**
 * Only treat `401` as a revoked OpenPi device token when the response carries
 * OpenPi's JSON `{ error: 'unauthorized' }` contract, so edge proxy HTML `401`s
 * never wipe a valid `localStorage` device token.
 */
export async function isDeviceUnauthorizedResponse(response: Response): Promise<boolean> {
  if (response.status !== 401) return false
  return (await readErrorCode(response)) === 'unauthorized'
}
