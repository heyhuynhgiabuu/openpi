import { z } from 'zod'
import {
  CF_ACCESS_EXPIRED_MESSAGE,
  isCfAccessInvalidResponse,
  isCfAccessRedirect,
  isDeviceUnauthorizedResponse,
} from './cfAccessResponse'
import {
  createDaemonTicketMethods,
  type PtyTicketResponse,
  type RequestUploadTicketInput,
  type UploadPutResponse,
  type UploadTicketResponse,
} from './daemonTickets'
import { openDaemonSseStream, type SseFrame, type SseStatus } from './sseStream'

export class DaemonRpcError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.name = 'DaemonRpcError'
    this.status = status
    this.code = code
  }
}

export const daemonPairResponseSchema = z.object({
  deviceToken: z.string().min(1),
  deviceName: z.string().min(1),
})
export type DaemonPairResponse = z.infer<typeof daemonPairResponseSchema>

export const daemonHealthSchema = z
  .object({
    ok: z.boolean(),
    pid: z.number().int().positive().optional(),
    version: z.string().optional(),
    cipherSource: z.string().optional(),
  })
  .passthrough()
export type DaemonHealth = z.infer<typeof daemonHealthSchema>

export const daemonCapabilitiesSchema = z.object({
  controlEnabled: z.boolean(),
  hasActiveSession: z.boolean(),
  browserAvailable: z.boolean().optional(),
  multiSession: z.boolean().optional(),
})
export type DaemonCapabilities = z.infer<typeof daemonCapabilitiesSchema>

const fileSessionResponseSchema = z.object({
  ok: z.literal(true),
  ttlSeconds: z.number().int().positive(),
})

const rpcOkEnvelopeSchema = z.object({
  ok: z.literal(true),
  data: z.unknown(),
})

const rpcErrorEnvelopeSchema = z.object({
  error: z.string().optional(),
  message: z.string().optional(),
})

export interface DaemonClientOptions {
  readonly baseUrl: string
  readonly getToken: () => string | null
  readonly onUnauthorized?: () => void
  readonly onCfAccessExpired?: () => void
  readonly fetchImpl?: typeof fetch
}

export interface DaemonStreamHandlers {
  readonly onFrame: (frame: SseFrame) => void
  readonly onStatus?: (status: SseStatus) => void
}

export interface DaemonClient {
  readonly baseUrl: string
  pair(code: string, name: string): Promise<DaemonPairResponse>
  health(): Promise<DaemonHealth>
  capabilities(): Promise<DaemonCapabilities>
  rpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>
  ): Promise<T>
  requestPtyTicket(cwd: string, cols: number, rows: number): Promise<PtyTicketResponse>
  buildPtyWsUrl(ticket: string): string
  requestUploadTicket(input: RequestUploadTicketInput): Promise<UploadTicketResponse>
  uploadTicketBytes(ticket: string, mimeType: string, bytes: Uint8Array): Promise<UploadPutResponse>
  openGlobalEvents(handlers: DaemonStreamHandlers): () => void
  openConversationEvents(conversationId: number, handlers: DaemonStreamHandlers): () => void
  openFileSession(): Promise<number>
  closeFileSession(): Promise<void>
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, '')
}

async function parseErrorPayload(response: Response): Promise<{ code: string; message: string }> {
  const fallback = `HTTP ${response.status}`
  try {
    const raw: unknown = await response.json()
    const parsed = rpcErrorEnvelopeSchema.safeParse(raw)
    if (parsed.success) {
      const code = parsed.data.error ?? `http_${response.status}`
      return { code, message: parsed.data.message ?? code }
    }
  } catch {
    // Non-JSON error body.
  }
  return { code: `http_${response.status}`, message: fallback }
}

/**
 * Pure zero-DOM HTTP/RPC/SSE client for `openpi-daemon` (reusable in Electron main for PR 5).
 */
export function createDaemonClient(options: DaemonClientOptions): DaemonClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const fetchFn = options.fetchImpl ?? globalThis.fetch

  const authHeaders = (includeJson: boolean): Record<string, string> => {
    const headers: Record<string, string> = {}
    const token = options.getToken()
    if (token) headers.authorization = `Bearer ${token}`
    if (includeJson) headers['content-type'] = 'application/json'
    return headers
  }

  const checkAuthFailure = async (response: Response): Promise<void> => {
    if (await isCfAccessInvalidResponse(response)) {
      options.onCfAccessExpired?.()
      throw new DaemonRpcError(403, 'cf_access_invalid', CF_ACCESS_EXPIRED_MESSAGE)
    }
    if (await isDeviceUnauthorizedResponse(response)) {
      options.onUnauthorized?.()
      throw new DaemonRpcError(401, 'unauthorized', 'Unauthorized')
    }
  }

  const getJson = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await fetchFn(`${baseUrl}${path}`, {
      method: 'GET',
      headers: authHeaders(false),
      redirect: 'manual',
    })
    await checkAuthFailure(response)
    if (!response.ok) {
      const err = await parseErrorPayload(response)
      throw new DaemonRpcError(response.status, err.code, err.message)
    }
    const raw: unknown = await response.json()
    return schema.parse(raw)
  }

  const ticketMethods = createDaemonTicketMethods({
    baseUrl,
    fetchFn,
    authHeaders,
    onUnauthorized: options.onUnauthorized,
    onCfAccessExpired: options.onCfAccessExpired,
    toError: async (response) => {
      if (isCfAccessRedirect(response) || (await isCfAccessInvalidResponse(response))) {
        return new DaemonRpcError(403, 'cf_access_invalid', CF_ACCESS_EXPIRED_MESSAGE)
      }
      if (await isDeviceUnauthorizedResponse(response)) {
        return new DaemonRpcError(401, 'unauthorized', 'Unauthorized')
      }
      const err = await parseErrorPayload(response)
      return new DaemonRpcError(response.status, err.code, err.message)
    },
  })

  return {
    baseUrl,

    async pair(code: string, name: string): Promise<DaemonPairResponse> {
      const response = await fetchFn(`${baseUrl}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, name }),
        redirect: 'manual',
      })
      if (await isCfAccessInvalidResponse(response)) {
        options.onCfAccessExpired?.()
        throw new DaemonRpcError(403, 'cf_access_invalid', CF_ACCESS_EXPIRED_MESSAGE)
      }
      if (!response.ok) {
        const err = await parseErrorPayload(response)
        throw new DaemonRpcError(response.status, err.code, err.message)
      }
      const raw: unknown = await response.json()
      return daemonPairResponseSchema.parse(raw)
    },

    health(): Promise<DaemonHealth> {
      return getJson('/api/health', daemonHealthSchema)
    },

    capabilities(): Promise<DaemonCapabilities> {
      return getJson('/api/capabilities', daemonCapabilitiesSchema)
    },

    async rpc<T = unknown>(
      method: string,
      params: Record<string, unknown> = {},
      schema?: z.ZodType<T, z.ZodTypeDef, unknown>
    ): Promise<T> {
      const response = await fetchFn(`${baseUrl}/api/rpc/${encodeURIComponent(method)}`, {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify(params),
        redirect: 'manual',
      })
      await checkAuthFailure(response)
      if (!response.ok) {
        const err = await parseErrorPayload(response)
        throw new DaemonRpcError(response.status, err.code, err.message)
      }
      const raw: unknown = await response.json()
      const envelope = rpcOkEnvelopeSchema.parse(raw)
      if (schema) return schema.parse(envelope.data)
      // SAFETY: callers omitting `schema` expect the raw validated envelope `data` payload typed as `T`.
      return envelope.data as T
    },

    ...ticketMethods,

    openGlobalEvents(handlers: DaemonStreamHandlers): () => void {
      return openDaemonSseStream({
        url: `${baseUrl}/api/events`,
        getToken: options.getToken,
        onFrame: handlers.onFrame,
        onStatus: handlers.onStatus,
        onUnauthorized: options.onUnauthorized,
        onCfAccessExpired: options.onCfAccessExpired,
        fetchImpl: fetchFn,
      })
    },

    openConversationEvents(conversationId: number, handlers: DaemonStreamHandlers): () => void {
      return openDaemonSseStream({
        url: `${baseUrl}/api/conversations/${conversationId}/events`,
        getToken: options.getToken,
        onFrame: handlers.onFrame,
        onStatus: handlers.onStatus,
        onUnauthorized: options.onUnauthorized,
        onCfAccessExpired: options.onCfAccessExpired,
        fetchImpl: fetchFn,
      })
    },

    async openFileSession(): Promise<number> {
      const response = await fetchFn(`${baseUrl}/api/files/session`, {
        method: 'POST',
        headers: authHeaders(false),
        credentials: 'same-origin',
        redirect: 'manual',
      })
      await checkAuthFailure(response)
      if (!response.ok) {
        const err = await parseErrorPayload(response)
        throw new DaemonRpcError(response.status, err.code, err.message)
      }
      const raw: unknown = await response.json()
      return fileSessionResponseSchema.parse(raw).ttlSeconds
    },

    async closeFileSession(): Promise<void> {
      const response = await fetchFn(`${baseUrl}/api/files/logout`, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'manual',
      })
      if (await isCfAccessInvalidResponse(response)) {
        options.onCfAccessExpired?.()
        throw new DaemonRpcError(403, 'cf_access_invalid', CF_ACCESS_EXPIRED_MESSAGE)
      }
      if (!response.ok) {
        const err = await parseErrorPayload(response)
        throw new DaemonRpcError(response.status, err.code, err.message)
      }
    },
  }
}
