import type { ModelInfo, ProviderInfo, WorkspaceInfo } from '../../src/lib/ipc'
import type {
  CreatedBackgroundConversation,
  CreateBackgroundConversationInput,
  SetBackgroundModelResult,
} from '../session/durableBackgroundOps'
import { daemonCreateConversationSchema, daemonSetModelSchema } from './protocol'
import type { RemoteHandlerResult } from './handlers'
import type { RemoteRequestContext } from './server'
import { parseConversationIdParam } from './serverBind'

export interface DaemonApiDeps {
  isControlEnabled: () => boolean
  listWorkspaces: () => Promise<WorkspaceInfo[]>
  listModels: () => Promise<ModelInfo[]>
  listProviders: () => Promise<ProviderInfo[]>
  createConversation: (
    input: CreateBackgroundConversationInput
  ) => Promise<CreatedBackgroundConversation>
  setConversationModel: (input: {
    conversationId: number
    provider: string
    modelId: string
    thinkingLevel?: string
  }) => Promise<SetBackgroundModelResult>
  onAudit?: (line: string) => void
}

function mapStructuredError(error: unknown): RemoteHandlerResult {
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number' &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    if (
      error.status === 400 ||
      error.status === 403 ||
      error.status === 404 ||
      error.status === 409
    ) {
      return { status: error.status, body: { error: error.code } }
    }
  }
  throw error
}

const CREATE_WINDOW_MS = 60_000
const MAX_CREATES_PER_DEVICE = 10
const MAX_CREATES_GLOBAL = 30

interface CreateAttempt {
  deviceId: number
  at: number
}

export interface ConversationCreateLimiter {
  tryAcquire: (deviceId: number) => boolean
}

export function createConversationCreateLimiter(
  now: () => number = Date.now
): ConversationCreateLimiter {
  let attempts: CreateAttempt[] = []
  return {
    tryAcquire: (deviceId: number): boolean => {
      const current = now()
      const cutoff = current - CREATE_WINDOW_MS
      attempts = attempts.filter((attempt) => attempt.at >= cutoff)
      const byDevice = attempts.filter((attempt) => attempt.deviceId === deviceId).length
      if (byDevice >= MAX_CREATES_PER_DEVICE) return false
      if (attempts.length >= MAX_CREATES_GLOBAL) return false
      attempts.push({ deviceId, at: current })
      return true
    },
  }
}

export function createDaemonApiHandlers(
  deps: DaemonApiDeps,
  now: () => number = Date.now
): {
  createConversation: (context: RemoteRequestContext) => Promise<RemoteHandlerResult>
  setModel: (context: RemoteRequestContext) => Promise<RemoteHandlerResult>
} {
  const limiter = createConversationCreateLimiter(now)
  return {
    createConversation: (context) => handleDaemonCreateConversation(deps, context, limiter),
    setModel: (context) => handleDaemonSetModel(deps, context),
  }
}

export async function handleDaemonCreateConversation(
  deps: DaemonApiDeps,
  context: RemoteRequestContext,
  limiter: ConversationCreateLimiter
): Promise<RemoteHandlerResult> {
  if (context.role === 'viewer') return { status: 403, body: { error: 'insufficient_role' } }
  if (!deps.isControlEnabled()) {
    return { status: 403, body: { error: 'remote_control_disabled' } }
  }
  const decoded = daemonCreateConversationSchema.safeParse(context.body)
  if (!decoded.success) {
    return { status: 400, body: { error: 'invalid_request' } }
  }
  if (!limiter.tryAcquire(context.deviceId)) {
    return { status: 429, body: { error: 'rate_limited' } }
  }
  try {
    const created = await deps.createConversation(decoded.data)
    deps.onAudit?.(
      `[openpi:daemon] create conv=${created.conversationId} cwd=${created.cwd} from device #${context.deviceId}`
    )
    return created
  } catch (error) {
    return mapStructuredError(error)
  }
}

export async function handleDaemonSetModel(
  deps: DaemonApiDeps,
  context: RemoteRequestContext
): Promise<RemoteHandlerResult> {
  if (context.role === 'viewer') return { status: 403, body: { error: 'insufficient_role' } }
  if (!deps.isControlEnabled()) {
    return { status: 403, body: { error: 'remote_control_disabled' } }
  }
  const convId = parseConversationIdParam(context.params.id ?? '')
  if (convId === null) {
    return { status: 400, body: { error: 'invalid_conversation_id' } }
  }
  const decoded = daemonSetModelSchema.safeParse(context.body)
  if (!decoded.success) {
    return { status: 400, body: { error: 'invalid_request' } }
  }
  try {
    const result = await deps.setConversationModel({
      conversationId: convId,
      provider: decoded.data.provider,
      modelId: decoded.data.modelId,
      thinkingLevel: decoded.data.thinkingLevel,
    })
    deps.onAudit?.(
      `[openpi:daemon] set-model conv=${convId} model=${result.model.provider}/${result.model.modelId} from device #${context.deviceId}`
    )
    return result
  } catch (error) {
    return mapStructuredError(error)
  }
}
