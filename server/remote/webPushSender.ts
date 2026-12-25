import https from 'node:https'
import {
  createPinnedLookup,
  isIpLiteralHost,
  resolveAndValidatePublicHost,
  type HostLookupFn,
} from '../services/egressIpGuard'
import { buildVapidAuthHeader, encryptWebPushPayload, type VapidKeyPair } from './webPushCrypto'

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high'

export interface WebPushSendParams {
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly payload: string
  readonly vapidKeys: VapidKeyPair
  readonly vapidSubject: string
  readonly ttlSeconds: number
  readonly urgency: PushUrgency
  readonly topic?: string
}

export type WebPushSendResult =
  | { readonly ok: true; readonly status: number }
  | { readonly ok: false; readonly gone: boolean; readonly status?: number; readonly error: string }

export interface WebPushSenderOptions {
  readonly lookupFn?: HostLookupFn
  readonly timeoutMs?: number
  readonly requestFn?: typeof https.request
}

const EXACT_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
])

const SUFFIX_ALLOWED_HOSTS: readonly string[] = [
  '.push.apple.com',
  '.notify.windows.com',
  '.push.services.mozilla.com',
]

const MAX_ENDPOINT_CHARS = 2048
const MAX_RESPONSE_BYTES = 8192
const DEFAULT_TIMEOUT_MS = 10_000
const TOPIC_RE = /^[A-Za-z0-9_-]{1,32}$/

/**
 * Validates an RFC 8030 §5.4 Web Push `Topic` header. Apple APNs strictly decodes
 * `Topic` as unpadded base64url (RFC 4648 §5), rejecting `len % 4 === 1` and non-canonical
 * strings with `400 BadWebPushTopic`.
 */
export function isValidPushTopic(topic: string): boolean {
  if (!TOPIC_RE.test(topic) || topic.length % 4 === 1) return false
  return Buffer.from(topic, 'base64url').toString('base64url') === topic
}

/** Encodes a short label (<= 24 UTF-8 bytes) into a canonical RFC 8030 base64url Topic. */
export function encodePushTopic(label: string): string {
  const encoded = Buffer.from(label, 'utf8').toString('base64url')
  if (!isValidPushTopic(encoded)) {
    throw new Error(`Push topic label "${label}" exceeds 32-char base64url limit`)
  }
  return encoded
}

function isAllowedPushHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  if (!lower || lower.endsWith('.')) return false
  if (isIpLiteralHost(lower)) return false
  if (EXACT_ALLOWED_HOSTS.has(lower)) return true
  return SUFFIX_ALLOWED_HOSTS.some(
    (suffix) => lower.endsWith(suffix) && lower.length > suffix.length
  )
}

/**
 * Validates that a browser push subscription endpoint is an HTTPS URL on an
 * approved push-service hostname with no credentials, non-443 port, or hash.
 */
export function validatePushEndpointUrl(raw: string): URL | null {
  if (!raw || raw.length > MAX_ENDPOINT_CHARS) return null
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password || parsed.hash) return null
  if (parsed.port !== '' && parsed.port !== '443') return null
  if (!isAllowedPushHost(parsed.hostname)) return null
  return parsed
}

/**
 * Sends a single encrypted Web Push message via `node:https` using pre-validated
 * DNS-pinned socket lookup (preventing DNS-rebinding TOCTOU) and zero redirect following.
 */
export async function sendWebPush(
  params: WebPushSendParams,
  options: WebPushSenderOptions = {}
): Promise<WebPushSendResult> {
  const url = validatePushEndpointUrl(params.endpoint)
  if (!url) {
    return { ok: false, gone: false, error: 'Push endpoint is not on an allowed HTTPS host' }
  }

  let addresses
  try {
    addresses = await resolveAndValidatePublicHost(url.hostname, options.lookupFn)
  } catch (err) {
    return {
      ok: false,
      gone: false,
      error: err instanceof Error ? err.message : 'Push endpoint DNS validation failed',
    }
  }

  let body: Buffer
  let authorization: string
  try {
    body = encryptWebPushPayload(params.payload, params.p256dh, params.auth)
    authorization = buildVapidAuthHeader({
      endpoint: url.toString(),
      subject: params.vapidSubject,
      keys: params.vapidKeys,
    })
  } catch (err) {
    return {
      ok: false,
      gone: false,
      error: err instanceof Error ? err.message : 'Push encryption failed',
    }
  }

  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(body.byteLength),
    TTL: String(Math.max(0, Math.floor(params.ttlSeconds))),
    Urgency: params.urgency,
  }
  if (params.topic && isValidPushTopic(params.topic)) {
    headers.Topic = params.topic
  }

  const reqFn = options.requestFn ?? https.request
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const lookup = createPinnedLookup(addresses)

  return new Promise<WebPushSendResult>((resolve) => {
    let settled = false
    const done = (result: WebPushSendResult): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const req = reqFn(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers,
        agent: false,
        lookup,
        servername: url.hostname,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0
        let received = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          const remaining = MAX_RESPONSE_BYTES - received
          if (remaining > 0) {
            chunks.push(chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining))
            received += Math.min(chunk.byteLength, remaining)
          }
        })
        res.on('end', () => {
          if (status >= 200 && status < 300) {
            done({ ok: true, status })
            return
          }
          // Never follow 3xx redirects; treat 404/410 as permanently expired subscription.
          const gone = status === 404 || status === 410
          const detail = Buffer.concat(chunks).toString('utf8').trim().slice(0, 200)
          done({
            ok: false,
            gone,
            status,
            error: detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`,
          })
        })
        res.on('error', (err) => {
          done({ ok: false, gone: false, status, error: err.message })
        })
      }
    )

    req.on('timeout', () => {
      req.destroy(new Error('Push request timed out'))
    })
    req.on('error', (err) => {
      done({ ok: false, gone: false, error: err.message })
    })
    req.end(body)
  })
}
