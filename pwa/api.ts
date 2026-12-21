/**
 * pwa/api — the PWA's only door to the remote server.
 *
 * Every call carries the paired device token from localStorage; responses are
 * parsed defensively (the phone treats the server as untrusted data too).
 * Nothing here is desktop code: plain fetch against same-origin /api routes.
 */

import { z } from 'zod'
import type { AskQuestionAnswerItem } from '../src/lib/askQuestionTypes'

const TOKEN_KEY = 'openpi-remote-token'

export function storedToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function storeToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    // Private-mode storage failures surface as an immediate 401 on next use.
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Nothing to recover.
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string
  ) {
    super(`API ${status}: ${code}`)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = storedToken()
  if (!token) throw new ApiError(401, 'no_token')
  const response = await fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  })
  if (response.status === 401) {
    clearToken()
    throw new ApiError(401, 'unauthorized')
  }
  if (!response.ok) {
    let code = 'error'
    try {
      const body = (await response.json()) as { error?: unknown }
      if (typeof body.error === 'string') code = body.error
    } catch {
      // Non-JSON error body; keep the generic code.
    }
    throw new ApiError(response.status, code)
  }
  return (await response.json()) as T
}

export interface RemoteGate {
  id: string
  kind: 'confirm' | 'input'
  title: string
  summary: string
  attribution?: {
    workspaceName?: string
    sessionTitle?: string
    subagentName?: string
  }
  payload?: unknown
  createdAt: number
  expiresAt: number
  gateToken: string
}

export const remoteCapabilitiesSchema = z.object({
  controlEnabled: z.boolean(),
  hasActiveSession: z.boolean(),
  browserAvailable: z.boolean().optional(),
  multiSession: z.boolean().optional(),
})
export type RemoteCapabilities = z.infer<typeof remoteCapabilitiesSchema>

export const remoteWorkspaceSchema = z.object({
  path: z.string(),
  displayName: z.string(),
  lastOpenedAt: z.string().nullable(),
  sessionCount: z.number(),
})
export type RemoteWorkspaceItem = z.infer<typeof remoteWorkspaceSchema>

export const remoteModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  reasoning: z.boolean(),
  contextWindow: z.number(),
  thinkingLevels: z.array(z.string()).optional(),
})
export type RemoteModelInfo = z.infer<typeof remoteModelSchema>

export const createdConversationSchema = z.object({
  conversationId: z.number().int().positive(),
  sessionPath: z.string(),
  cwd: z.string(),
  model: z.object({ provider: z.string(), modelId: z.string() }),
  thinkingLevel: z.string().nullable(),
})
export type CreatedConversationResult = z.infer<typeof createdConversationSchema>

export const setModelResultSchema = z.object({
  ok: z.literal(true),
  model: z.object({ provider: z.string(), modelId: z.string() }),
  thinkingLevel: z.string(),
})
export type SetModelResult = z.infer<typeof setModelResultSchema>

const workspacesResponseSchema = z.object({ workspaces: z.array(remoteWorkspaceSchema) })
const modelsResponseSchema = z.object({ models: z.array(remoteModelSchema) })

export function parseDurableConversationId(sessionPath: string): number | null {
  const match = /^durable:\/\/([1-9]\d*)$/.exec(sessionPath)
  if (!match) return null
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) ? parsed : null
}

const MODEL_KEY_SEP = '\u0000'

export function encodeModelKey(provider: string, modelId: string): string {
  return `${provider}${MODEL_KEY_SEP}${modelId}`
}

export function decodeModelKey(raw: string): { provider: string; modelId: string } | null {
  const index = raw.indexOf(MODEL_KEY_SEP)
  if (index <= 0 || index === raw.length - 1) return null
  return { provider: raw.slice(0, index), modelId: raw.slice(index + 1) }
}

export interface RemoteSessionItem {
  path: string
  title: string
  workspacePath: string
  workspaceName: string
  updatedAt: string
  lastModel: string
  cost: number
}

/** Generates a unique requestId that works on both HTTPS and plain HTTP LAN origins. */
function createRequestId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16)
      crypto.getRandomValues(bytes)
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    }
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export const api = {
  pair: async (code: string, name: string): Promise<{ deviceToken: string }> => {
    const response = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name }),
    })
    if (!response.ok) {
      let code_ = 'error'
      try {
        const body = (await response.json()) as { error?: unknown }
        if (typeof body.error === 'string') code_ = body.error
      } catch {
        // Keep generic.
      }
      throw new ApiError(response.status, code_)
    }
    return (await response.json()) as { deviceToken: string }
  },
  capabilities: async (): Promise<RemoteCapabilities> =>
    remoteCapabilitiesSchema.parse(await request<unknown>('/api/capabilities')),
  sessionList: () => request<{ sessions: RemoteSessionItem[] }>('/api/session-list'),
  workspaces: async (): Promise<{ workspaces: RemoteWorkspaceItem[] }> =>
    workspacesResponseSchema.parse(await request<unknown>('/api/workspaces')),
  models: async (): Promise<{ models: RemoteModelInfo[] }> =>
    modelsResponseSchema.parse(await request<unknown>('/api/models')),
  createConversation: async (input: {
    cwd: string
    model?: { provider: string; modelId: string }
    thinkingLevel?: string
  }): Promise<CreatedConversationResult> =>
    createdConversationSchema.parse(
      await request<unknown>('/api/conversations', {
        method: 'POST',
        body: JSON.stringify(input),
      })
    ),
  setConversationModel: async (
    conversationId: number,
    input: { provider: string; modelId: string; thinkingLevel?: string }
  ): Promise<SetModelResult> =>
    setModelResultSchema.parse(
      await request<unknown>(`/api/conversations/${conversationId}/model`, {
        method: 'POST',
        body: JSON.stringify(input),
      })
    ),
  sendConversationPrompt: (conversationId: number, text: string, requestId?: string) =>
    request<{ ok: boolean }>(`/api/conversations/${conversationId}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text, requestId: requestId ?? createRequestId() }),
    }),
  sendConversationSteer: (conversationId: number, text: string, requestId?: string) =>
    request<{ ok: boolean }>(`/api/conversations/${conversationId}/steer`, {
      method: 'POST',
      body: JSON.stringify({ text, requestId: requestId ?? createRequestId() }),
    }),
  sendConversationFollowUp: (conversationId: number, text: string, requestId?: string) =>
    request<{ ok: boolean }>(`/api/conversations/${conversationId}/follow-up`, {
      method: 'POST',
      body: JSON.stringify({ text, requestId: requestId ?? createRequestId() }),
    }),
  abortConversation: (conversationId: number) =>
    request<{ ok: boolean }>(`/api/conversations/${conversationId}/abort`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  sendPrompt: (text: string, requestId?: string) =>
    request<{ ok: boolean }>('/api/session/prompt', {
      method: 'POST',
      body: JSON.stringify({ text, requestId: requestId ?? createRequestId() }),
    }),
  sendSteer: (text: string, requestId?: string) =>
    request<{ ok: boolean }>('/api/session/steer', {
      method: 'POST',
      body: JSON.stringify({ text, requestId: requestId ?? createRequestId() }),
    }),
  sendFollowUp: (text: string, requestId?: string) =>
    request<{ ok: boolean }>('/api/session/follow-up', {
      method: 'POST',
      body: JSON.stringify({ text, requestId: requestId ?? createRequestId() }),
    }),
  abortSession: () =>
    request<{ ok: boolean }>('/api/session/abort', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  gates: () => request<{ gates: RemoteGate[] }>('/api/gates'),
  turnChanges: () =>
    request<{
      changes: Array<{ path: string; status: string; totalAdded: number; totalRemoved: number }>
    }>('/api/turn-changes'),
  decideGate: (
    id: string,
    approve: boolean,
    gateToken: string,
    approvedIndexes?: number[],
    answers?: AskQuestionAnswerItem[]
  ): Promise<unknown> => {
    const body: {
      gateToken: string
      approvedIndexes?: number[]
      answers?: AskQuestionAnswerItem[]
    } = { gateToken }
    if (approvedIndexes !== undefined) body.approvedIndexes = approvedIndexes
    if (answers !== undefined) body.answers = answers
    return request(`/api/gates/${encodeURIComponent(id)}/${approve ? 'approve' : 'deny'}`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
}
