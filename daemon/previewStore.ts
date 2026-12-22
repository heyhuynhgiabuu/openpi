import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import {
  MAX_PREVIEW_SLOTS,
  PREVIEW_CSP,
  PREVIEW_PERMISSIONS_POLICY,
  UUID_RE,
} from '../electron/services/previewPolicy'
import {
  disposeHtmlPreviewRequestSchema,
  HTML_PREVIEW_MAX_BYTES,
  setHtmlPreviewRequestSchema,
  setHtmlPreviewResultSchema,
} from '../src/lib/ipc'
import {
  DEFAULT_RPC_MAX_BODY_BYTES,
  defineRpcMethod,
  PROMPT_RPC_MAX_BODY_BYTES,
  RpcError,
  type RpcMethodSpec,
} from './rpc/types'

export const MAX_PREVIEWS_PER_DEVICE = 8
export const PREVIEW_TTL_MS = 15 * 60_000
export const PREVIEW_RATE_WINDOW_MS = 60_000
export const MAX_PREVIEWS_PER_MINUTE = 30
export const PREVIEW_ROUTE_PREFIX = '/api/files/preview/'

interface PreviewSlot {
  readonly html: string
  readonly deviceId: number
  readonly expiresAt: number
}

export interface DaemonPreviewStoreOptions {
  readonly now?: () => number
  readonly ttlMs?: number
  readonly maxPerDevice?: number
  readonly maxGlobal?: number
  readonly maxPerMinute?: number
}

export interface DaemonPreviewStore {
  readonly methods: ReadonlyArray<[string, RpcMethodSpec]>
  servePreview(token: string, deviceId: number, response: ServerResponse): void
  dropDevice(deviceId: number): void
  clear(): void
}

function writeNotFound(response: ServerResponse): void {
  response.writeHead(404, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end('Preview not found')
}

export function createDaemonPreviewStore(
  options: DaemonPreviewStoreOptions = {}
): DaemonPreviewStore {
  const now = options.now ?? Date.now
  const ttlMs = options.ttlMs ?? PREVIEW_TTL_MS
  const maxPerDevice = options.maxPerDevice ?? MAX_PREVIEWS_PER_DEVICE
  const maxGlobal = options.maxGlobal ?? MAX_PREVIEW_SLOTS
  const maxPerMinute = options.maxPerMinute ?? MAX_PREVIEWS_PER_MINUTE
  const slots = new Map<string, PreviewSlot>()
  const recentByDevice = new Map<number, number[]>()

  const checkPreviewRateLimit = (deviceId: number) => {
    const ts = now()
    const cutoff = ts - PREVIEW_RATE_WINDOW_MS
    if (recentByDevice.size > 128) {
      for (const [id, timestamps] of recentByDevice.entries()) {
        const active = timestamps.filter((stamp) => stamp > cutoff)
        if (active.length === 0) recentByDevice.delete(id)
        else recentByDevice.set(id, active)
      }
    }
    const recent = (recentByDevice.get(deviceId) ?? []).filter((stamp) => stamp > cutoff)
    if (recent.length >= maxPerMinute) {
      recentByDevice.set(deviceId, recent)
      return {
        status: 429,
        body: { error: 'rate_limited', message: 'Too many HTML preview requests recently' },
      }
    }
    recent.push(ts)
    recentByDevice.set(deviceId, recent)
    return null
  }

  const pruneExpired = (ts: number): void => {
    for (const [token, slot] of slots.entries()) {
      if (slot.expiresAt <= ts) slots.delete(token)
    }
  }

  const disposeSlot = (token: string, deviceId: number): boolean => {
    const normalized = token.toLowerCase()
    const slot = slots.get(normalized)
    if (!slot || slot.deviceId !== deviceId) return false
    return slots.delete(normalized)
  }

  const evictOldestForDevice = (deviceId: number): void => {
    let count = 0
    let oldestToken: string | undefined
    for (const [token, slot] of slots.entries()) {
      if (slot.deviceId !== deviceId) continue
      if (oldestToken === undefined) oldestToken = token
      count += 1
    }
    while (count >= maxPerDevice && oldestToken !== undefined) {
      slots.delete(oldestToken)
      count -= 1
      oldestToken = undefined
      for (const [token, slot] of slots.entries()) {
        if (slot.deviceId === deviceId) {
          oldestToken = token
          break
        }
      }
    }
  }

  const setPreview = (html: string, deviceId: number, previousToken?: string) => {
    if (Buffer.byteLength(html, 'utf8') > HTML_PREVIEW_MAX_BYTES) {
      throw new RpcError(
        413,
        'preview_too_large',
        `HTML preview exceeds ${HTML_PREVIEW_MAX_BYTES} byte limit`
      )
    }
    const ts = now()
    pruneExpired(ts)
    if (previousToken) disposeSlot(previousToken, deviceId)
    evictOldestForDevice(deviceId)
    while (slots.size >= maxGlobal) {
      const oldest = slots.keys().next().value
      if (oldest === undefined) break
      slots.delete(oldest)
    }
    const token = randomUUID().toLowerCase()
    slots.set(token, { html, deviceId, expiresAt: ts + ttlMs })
    return setHtmlPreviewResultSchema.parse({
      token,
      url: `${PREVIEW_ROUTE_PREFIX}${token}`,
    })
  }

  const methods: ReadonlyArray<[string, RpcMethodSpec]> = [
    [
      'preview.set',
      defineRpcMethod({
        access: 'read',
        // JSON escaping expands valid 2 MiB HTML past 2 MiB; enforce raw UTF-8 cap inside setPreview.
        maxBodyBytes: PROMPT_RPC_MAX_BODY_BYTES,
        beforeBody: checkPreviewRateLimit,
        schema: setHtmlPreviewRequestSchema.strict(),
        handler: ({ html, previousToken }, context) =>
          setPreview(html, context.deviceId, previousToken),
      }),
    ],
    [
      'preview.dispose',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: disposeHtmlPreviewRequestSchema.strict(),
        handler: ({ token }, context) => {
          disposeSlot(token, context.deviceId)
          return { ok: true }
        },
      }),
    ],
  ]

  return {
    methods,
    servePreview(rawToken: string, deviceId: number, response: ServerResponse): void {
      const token = rawToken.toLowerCase()
      if (!UUID_RE.test(token)) {
        writeNotFound(response)
        return
      }
      const ts = now()
      pruneExpired(ts)
      const slot = slots.get(token)
      if (!slot || slot.deviceId !== deviceId) {
        writeNotFound(response)
        return
      }
      const body = Buffer.from(slot.html, 'utf8')
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `sandbox allow-scripts; ${PREVIEW_CSP}`,
        'permissions-policy': PREVIEW_PERMISSIONS_POLICY,
        'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'private, no-store',
        'content-length': String(body.byteLength),
      })
      response.end(body)
    },
    dropDevice(deviceId: number): void {
      recentByDevice.delete(deviceId)
      for (const [token, slot] of slots.entries()) {
        if (slot.deviceId === deviceId) slots.delete(token)
      }
    },
    clear(): void {
      recentByDevice.clear()
      slots.clear()
    },
  }
}
