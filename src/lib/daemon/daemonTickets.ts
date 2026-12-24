import { z } from 'zod'
import type { PromptImage } from '../ipc'
import { isCfAccessInvalidResponse, isDeviceUnauthorizedResponse } from './cfAccessResponse'

export const ptyTicketResponseSchema = z.object({
  ok: z.literal(true),
  ticket: z.string().min(1),
  expiresAt: z.number().int().positive(),
  ttlSeconds: z.number().int().positive(),
})
export type PtyTicketResponse = z.infer<typeof ptyTicketResponseSchema>

export const ptyAttachTicketResponseSchema = ptyTicketResponseSchema.extend({
  ptyId: z.string().min(1),
  wsPath: z.string().min(1),
})
export type PtyAttachTicketResponse = z.infer<typeof ptyAttachTicketResponseSchema>

export const uploadTicketResponseSchema = z.object({
  ok: z.literal(true),
  ticket: z.string().min(1),
  uploadUrl: z.string().min(1),
  expiresAt: z.number().int().positive(),
  ttlSeconds: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
})
export type UploadTicketResponse = z.infer<typeof uploadTicketResponseSchema>

export const uploadPutResponseSchema = z.object({
  ok: z.literal(true),
  uploadId: z.string().min(1),
  mimeType: z.string().min(1),
  size: z.number().int().positive(),
})
export type UploadPutResponse = z.infer<typeof uploadPutResponseSchema>

export interface RequestUploadTicketInput {
  readonly cwd: string
  readonly fileName: string
  readonly mimeType: PromptImage['mimeType']
  readonly size: number
}

/** Pure zero-DOM helper deriving `ws:`/`wss:` PTY URL from `baseUrl` without `window.location`. */
export function buildDaemonPtyWsUrl(baseUrl: string, ticket: string): string {
  const url = new URL('/api/pty/ws', baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('ticket', ticket)
  return url.toString()
}

export function buildDaemonPtyAttachWsUrl(baseUrl: string, ptyId: string, ticket: string): string {
  const url = new URL(`/api/v1/pty/${encodeURIComponent(ptyId)}/attach`, baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('ticket', ticket)
  return url.toString()
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = globalThis.atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export interface DaemonTicketClientDeps {
  readonly baseUrl: string
  readonly fetchFn: typeof fetch
  readonly authHeaders: (includeJson: boolean) => Record<string, string>
  readonly onUnauthorized?: () => void
  readonly onCfAccessExpired?: () => void
  readonly toError: (response: Response) => Promise<Error>
}

export function createDaemonTicketMethods(deps: DaemonTicketClientDeps) {
  const { fetchFn } = deps
  const postTicket = async <T>(
    endpoint: string,
    payload: Record<string, unknown> | RequestUploadTicketInput,
    schema: z.ZodType<T>
  ): Promise<T> => {
    const response = await fetchFn(`${deps.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: deps.authHeaders(true),
      body: JSON.stringify(payload),
      redirect: 'manual',
    })
    if (await isCfAccessInvalidResponse(response)) {
      deps.onCfAccessExpired?.()
      throw await deps.toError(response)
    }
    if (await isDeviceUnauthorizedResponse(response)) {
      deps.onUnauthorized?.()
      throw await deps.toError(response)
    }
    if (!response.ok) throw await deps.toError(response)
    return schema.parse(await response.json())
  }

  return {
    requestPtyTicket(cwd: string, cols: number, rows: number): Promise<PtyTicketResponse> {
      return postTicket('/api/pty/ticket', { cwd, cols, rows }, ptyTicketResponseSchema)
    },
    requestPtyAttachTicket(ptyId: string): Promise<PtyAttachTicketResponse> {
      return postTicket('/api/pty/ticket', { ptyId }, ptyAttachTicketResponseSchema)
    },
    buildPtyWsUrl(ticket: string): string {
      return buildDaemonPtyWsUrl(deps.baseUrl, ticket)
    },
    buildPtyAttachWsUrl(ptyId: string, ticket: string): string {
      return buildDaemonPtyAttachWsUrl(deps.baseUrl, ptyId, ticket)
    },
    requestUploadTicket(input: RequestUploadTicketInput): Promise<UploadTicketResponse> {
      return postTicket('/api/uploads/ticket', input, uploadTicketResponseSchema)
    },
    requestJsonTicket<T>(
      endpoint: string,
      payload: Record<string, unknown>,
      schema: z.ZodType<T>
    ): Promise<T> {
      return postTicket(endpoint, payload, schema)
    },
    async putTicketBytes<T>(
      pathWithTicket: string,
      mimeType: string,
      bytes: Uint8Array,
      schema: z.ZodType<T>
    ): Promise<T> {
      const response = await fetchFn(`${deps.baseUrl}${pathWithTicket}`, {
        method: 'PUT',
        headers: { 'content-type': mimeType },
        credentials: 'same-origin',
        redirect: 'manual',
        body: bytes.slice(),
      })
      if (await isCfAccessInvalidResponse(response)) {
        deps.onCfAccessExpired?.()
        throw await deps.toError(response)
      }
      if (!response.ok) throw await deps.toError(response)
      return schema.parse(await response.json())
    },
    async uploadTicketBytes(
      ticket: string,
      mimeType: string,
      bytes: Uint8Array
    ): Promise<UploadPutResponse> {
      const response = await fetchFn(`${deps.baseUrl}/api/uploads/${encodeURIComponent(ticket)}`, {
        method: 'PUT',
        headers: { 'content-type': mimeType },
        credentials: 'same-origin',
        redirect: 'manual',
        body: bytes.slice(),
      })
      if (await isCfAccessInvalidResponse(response)) {
        deps.onCfAccessExpired?.()
        throw await deps.toError(response)
      }
      if (!response.ok) throw await deps.toError(response)
      return uploadPutResponseSchema.parse(await response.json())
    },
  }
}

export type DaemonTicketMethods = ReturnType<typeof createDaemonTicketMethods>
