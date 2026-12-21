import { z } from 'zod'
import {
  agentReviewChangeRequestSchema,
  agentReviewHunkRequestSchema,
  agentReviewSummarySchema,
  type AgentReviewSummary,
} from '../../src/lib/ipc'
import {
  clearAgentReviewChanges,
  keepAgentReviewChange,
  keepAgentReviewHunk,
  revertAgentReviewChange,
  revertAgentReviewChanges,
  revertAgentReviewHunk,
} from '../../electron/services/agentReview'
import { getAgentReviewSummary, getChange } from '../../electron/services/agentReviewStore'
import { durableSessionPath } from '../../electron/session/durablePath'
import { resolveAuthorizedCwd, type AuthorizedCwdDeps } from './authorizedCwd'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface AgentReviewRpcDeps extends AuthorizedCwdDeps {
  readonly isConversationAuthorized: (conversationId: number) => Promise<boolean>
}

const convIdSchema = z.number().int().positive().safe()
const scopeSchema = z.object({ cwd: z.string().min(1), conversationId: convIdSchema }).strict()
const changeSchema = agentReviewChangeRequestSchema
  .extend({ cwd: z.string().min(1), conversationId: convIdSchema })
  .strict()
const hunkSchema = agentReviewHunkRequestSchema
  .extend({ cwd: z.string().min(1), conversationId: convIdSchema })
  .strict()

async function resolveScope(
  deps: AgentReviewRpcDeps,
  cwdRaw: string,
  conversationId: number
): Promise<{ cwd: string; sessionKey: string }> {
  const { cwd } = await resolveAuthorizedCwd(deps, cwdRaw)
  if (!(await deps.isConversationAuthorized(conversationId))) {
    throw new RpcError(404, 'not_found', 'Conversation not found')
  }
  return { cwd, sessionKey: durableSessionPath(conversationId) }
}

function summarize(cwd: string, sessionKey: string): AgentReviewSummary {
  return agentReviewSummarySchema.parse(getAgentReviewSummary(cwd, sessionKey))
}

function isOwned(id: string, cwd: string, sessionKey: string): boolean {
  const change = getChange(id)
  return change !== null && change.cwd === cwd && (change.sessionKey ?? null) === sessionKey
}

function runSafely(fn: () => AgentReviewSummary): AgentReviewSummary {
  try {
    return agentReviewSummarySchema.parse(fn())
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Review action failed'
    if (/protected/i.test(message)) throw new RpcError(403, 'protected_path', message)
    throw new RpcError(400, 'review_failed', message)
  }
}

export function buildAgentReviewRpcMethods(
  deps: AgentReviewRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const read = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'read', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })
  const mutate = <T extends z.ZodTypeAny>(schema: T, handler: RpcMethodSpec<T>['handler']) =>
    defineRpcMethod({ access: 'mutate', maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES, schema, handler })

  return [
    [
      'agentReview.list',
      read(scopeSchema, async ({ cwd: rawCwd, conversationId }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        return summarize(cwd, sessionKey)
      }),
    ],
    [
      'agentReview.keep',
      mutate(changeSchema, async ({ cwd: rawCwd, conversationId, id }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        if (isOwned(id, cwd, sessionKey)) keepAgentReviewChange(id)
        return summarize(cwd, sessionKey)
      }),
    ],
    [
      'agentReview.revert',
      mutate(changeSchema, async ({ cwd: rawCwd, conversationId, id }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        if (isOwned(id, cwd, sessionKey)) return runSafely(() => revertAgentReviewChange(id))
        return summarize(cwd, sessionKey)
      }),
    ],
    [
      'agentReview.keepHunk',
      mutate(hunkSchema, async ({ cwd: rawCwd, conversationId, id, index }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        if (isOwned(id, cwd, sessionKey)) return runSafely(() => keepAgentReviewHunk(id, index))
        return summarize(cwd, sessionKey)
      }),
    ],
    [
      'agentReview.revertHunk',
      mutate(hunkSchema, async ({ cwd: rawCwd, conversationId, id, index }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        if (isOwned(id, cwd, sessionKey)) return runSafely(() => revertAgentReviewHunk(id, index))
        return summarize(cwd, sessionKey)
      }),
    ],
    [
      'agentReview.revertAll',
      mutate(scopeSchema, async ({ cwd: rawCwd, conversationId }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        return runSafely(() => revertAgentReviewChanges(cwd, sessionKey))
      }),
    ],
    [
      'agentReview.clear',
      mutate(scopeSchema, async ({ cwd: rawCwd, conversationId }) => {
        const { cwd, sessionKey } = await resolveScope(deps, rawCwd, conversationId)
        return runSafely(() => clearAgentReviewChanges(cwd, sessionKey))
      }),
    ],
  ]
}
