import { z } from 'zod'
import { MAX_PROMPT_IMAGES, promptImageSchema, setOrchestratorSchema } from '../../src/lib/ipc'
import { durableSessionPath } from '../../server/session/durablePath'
import { UPLOAD_ID_RE, type DaemonUploadStore } from '../uploadStore'
import {
  isRegisteredDaemonConversation,
  isRegisteredDurableSession,
} from './registeredConversation'
import type { SessionRpcDeps } from './sessionMethods'
import {
  DEFAULT_RPC_MAX_BODY_BYTES,
  defineRpcMethod,
  PROMPT_RPC_MAX_BODY_BYTES,
  RpcError,
  type RpcMethodSpec,
} from './types'

export interface ConversationRpcDeps extends SessionRpcDeps {
  readonly uploads?: DaemonUploadStore
}

const convIdSchema = z.number().int().positive().safe()
const requestIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => !v.includes('\0'), 'invalid requestId')

const submitSchema = z
  .object({
    conversationId: convIdSchema,
    text: z.string().max(100_000),
    images: z.array(promptImageSchema).max(MAX_PROMPT_IMAGES).optional(),
    uploadIds: z
      .array(z.string().regex(UPLOAD_ID_RE))
      .max(MAX_PROMPT_IMAGES)
      .refine((ids) => new Set(ids).size === ids.length, 'duplicate uploadIds')
      .optional(),
    requestId: requestIdSchema,
  })
  .strict()
  .refine((v) => (v.images?.length ?? 0) + (v.uploadIds?.length ?? 0) <= MAX_PROMPT_IMAGES, {
    message: `too many images (max ${MAX_PROMPT_IMAGES})`,
  })
  .refine(
    (v) => v.text.trim().length > 0 || (v.images?.length ?? 0) + (v.uploadIds?.length ?? 0) > 0,
    'empty input'
  )

async function submitWithUploads(
  deps: ConversationRpcDeps,
  mode: 'prompt' | 'steer' | 'follow_up',
  input: z.infer<typeof submitSchema>,
  deviceId: number
): Promise<{ ok: true }> {
  if (
    !(await isRegisteredDurableSession(deps.sessionIndex, input.conversationId, {
      requireActive: true,
    }))
  ) {
    throw new RpcError(404, 'not_found')
  }
  const requestId = `rpc:${deviceId}:${input.requestId}`
  if (!input.uploadIds || input.uploadIds.length === 0) {
    return deps.host.submitConversationInput(
      input.conversationId,
      mode,
      input.text,
      requestId,
      input.images
    )
  }
  if (!deps.uploads) throw new RpcError(501, 'uploads_unavailable', 'Image uploads are unavailable')
  const workspacePath = deps.sessionIndex.getDurableWorkspacePath(
    durableSessionPath(input.conversationId)
  )
  const acquired = deps.uploads.acquireForPrompt(input.uploadIds, deviceId, workspacePath)
  if (!acquired.ok) {
    throw new RpcError(acquired.status, acquired.error)
  }
  try {
    const merged = [...(input.images ?? []), ...acquired.images]
    const result = await deps.host.submitConversationInput(
      input.conversationId,
      mode,
      input.text,
      requestId,
      merged
    )
    acquired.commit()
    return result
  } catch (err) {
    acquired.release()
    throw err
  }
}

export function buildConversationRpcMethods(
  deps: ConversationRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const mutate = <T extends z.ZodTypeAny>(
    schema: T,
    handler: RpcMethodSpec<T>['handler'],
    maxBodyBytes = DEFAULT_RPC_MAX_BODY_BYTES
  ) => defineRpcMethod({ access: 'mutate', maxBodyBytes, schema, handler })
  const requireRegistered = async (conversationId: number, requireActive = false) => {
    if (!(await isRegisteredDurableSession(deps.sessionIndex, conversationId, { requireActive }))) {
      throw new RpcError(404, 'not_found')
    }
  }

  return [
    [
      'sessions.prompt',
      mutate(
        submitSchema,
        (input, ctx) => submitWithUploads(deps, 'prompt', input, ctx.deviceId),
        PROMPT_RPC_MAX_BODY_BYTES
      ),
    ],
    [
      'sessions.steer',
      mutate(
        submitSchema,
        (input, ctx) => submitWithUploads(deps, 'steer', input, ctx.deviceId),
        PROMPT_RPC_MAX_BODY_BYTES
      ),
    ],
    [
      'sessions.followUp',
      mutate(
        submitSchema,
        (input, ctx) => submitWithUploads(deps, 'follow_up', input, ctx.deviceId),
        PROMPT_RPC_MAX_BODY_BYTES
      ),
    ],
    [
      'sessions.abort',
      mutate(z.object({ conversationId: convIdSchema }).strict(), async ({ conversationId }) => {
        if (!(await isRegisteredDaemonConversation(deps.sessionIndex, deps.host, conversationId))) {
          throw new RpcError(404, 'not_found')
        }
        await deps.host.abortConversation(conversationId)
        return { ok: true }
      }),
    ],
    [
      'sessions.abortSubmission',
      mutate(
        z.object({ conversationId: convIdSchema, submissionId: convIdSchema }).strict(),
        async ({ conversationId, submissionId }) => {
          await requireRegistered(conversationId, true)
          return deps.host.abortSubmission(conversationId, submissionId)
        }
      ),
    ],
    [
      'sessions.setModel',
      mutate(
        z
          .object({
            conversationId: convIdSchema,
            provider: z.string().trim().min(1).max(128),
            modelId: z.string().trim().min(1).max(256),
            thinkingLevel: z.string().trim().min(1).max(32).optional(),
          })
          .strict(),
        async (input) => {
          await requireRegistered(input.conversationId)
          return deps.host.setBackgroundConversationModel(input)
        }
      ),
    ],
    [
      'sessions.setThinking',
      mutate(
        z.object({ conversationId: convIdSchema, level: z.string().min(1).max(32) }).strict(),
        async ({ conversationId, level }) => {
          await requireRegistered(conversationId)
          return deps.host.setConversationThinking(conversationId, level)
        }
      ),
    ],
    [
      'sessions.setOrchestrator',
      mutate(
        setOrchestratorSchema.extend({ conversationId: convIdSchema }).strict(),
        async ({ conversationId, ...rest }) => {
          await requireRegistered(conversationId)
          return deps.host.setConversationOrchestrator(conversationId, rest)
        }
      ),
    ],
    [
      'sessions.compact',
      mutate(
        z
          .object({ conversationId: convIdSchema, instructions: z.string().max(4000).optional() })
          .strict(),
        async ({ conversationId, instructions }) => {
          await requireRegistered(conversationId)
          return deps.host.compactConversation(conversationId, instructions)
        }
      ),
    ],
    [
      'sessions.fork',
      mutate(
        z.object({ conversationId: convIdSchema, entryId: z.string().min(1).optional() }).strict(),
        async ({ conversationId, entryId }) => {
          await requireRegistered(conversationId)
          return deps.host.forkConversation(conversationId, entryId)
        }
      ),
    ],
    [
      'sessions.navigateTree',
      mutate(
        z.object({ conversationId: convIdSchema, entryId: z.string().min(1) }).strict(),
        async ({ conversationId, entryId }) => {
          await requireRegistered(conversationId)
          return deps.host.navigateConversationTree(conversationId, entryId)
        }
      ),
    ],
    [
      'subagents.stop',
      mutate(
        z
          .object({
            parentConversationId: convIdSchema,
            name: z.string().min(1).optional(),
            childConversationId: convIdSchema.optional(),
          })
          .strict(),
        async ({ parentConversationId, name, childConversationId }) => {
          await requireRegistered(parentConversationId)
          return deps.host.stopSubagent(parentConversationId, { name, childConversationId })
        }
      ),
    ],
    [
      'subagents.sendMessage',
      mutate(
        z
          .object({
            parentConversationId: convIdSchema,
            childConversationId: convIdSchema,
            message: z.string().min(1).max(16_000),
            mode: z.enum(['steer', 'followUp']),
          })
          .strict(),
        async ({ parentConversationId, childConversationId, message, mode }) => {
          await requireRegistered(parentConversationId)
          const auth = await deps.host.authorizeSubagentConversation(childConversationId)
          if (!auth || auth.rootConversationId !== parentConversationId) {
            throw new RpcError(404, 'not_found')
          }
          return deps.host.sendSubagentMessage(
            parentConversationId,
            childConversationId,
            message,
            mode
          )
        }
      ),
    ],
    [
      'gates.resolveExtensionUi',
      defineRpcMethod({
        access: 'gate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: z.unknown(),
        handler: (raw) =>
          deps.uiEvents.resolveWebExtensionUi(raw, {
            controlEnabled: deps.isControlEnabled(),
            resolveHost: () => deps.host,
          }),
      }),
    ],
  ]
}
