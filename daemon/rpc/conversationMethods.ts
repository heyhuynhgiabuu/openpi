import { z } from 'zod'
import { MAX_PROMPT_IMAGES, promptImageSchema, setOrchestratorSchema } from '../../src/lib/ipc'
import { durableSessionPath } from '../../electron/session/durablePath'
import type { SessionRpcDeps } from './sessionMethods'
import {
  DEFAULT_RPC_MAX_BODY_BYTES,
  defineRpcMethod,
  PROMPT_RPC_MAX_BODY_BYTES,
  RpcError,
  type RpcMethodSpec,
} from './types'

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
    requestId: requestIdSchema,
  })
  .strict()
  .refine((v) => v.text.trim().length > 0 || (v.images?.length ?? 0) > 0, 'empty input')

export function buildConversationRpcMethods(
  deps: SessionRpcDeps
): ReadonlyArray<[string, RpcMethodSpec]> {
  const mutate = <T extends z.ZodTypeAny>(
    schema: T,
    handler: RpcMethodSpec<T>['handler'],
    maxBodyBytes = DEFAULT_RPC_MAX_BODY_BYTES
  ) => defineRpcMethod({ access: 'mutate', maxBodyBytes, schema, handler })

  return [
    [
      'sessions.prompt',
      mutate(
        submitSchema,
        (input, ctx) =>
          deps.host.submitConversationInput(
            input.conversationId,
            'prompt',
            input.text,
            `rpc:${ctx.deviceId}:${input.requestId}`,
            input.images
          ),
        PROMPT_RPC_MAX_BODY_BYTES
      ),
    ],
    [
      'sessions.steer',
      mutate(
        submitSchema,
        (input, ctx) =>
          deps.host.submitConversationInput(
            input.conversationId,
            'steer',
            input.text,
            `rpc:${ctx.deviceId}:${input.requestId}`,
            input.images
          ),
        PROMPT_RPC_MAX_BODY_BYTES
      ),
    ],
    [
      'sessions.followUp',
      mutate(
        submitSchema,
        (input, ctx) =>
          deps.host.submitConversationInput(
            input.conversationId,
            'follow_up',
            input.text,
            `rpc:${ctx.deviceId}:${input.requestId}`,
            input.images
          ),
        PROMPT_RPC_MAX_BODY_BYTES
      ),
    ],
    [
      'sessions.abort',
      mutate(z.object({ conversationId: convIdSchema }).strict(), async ({ conversationId }) => {
        if (!(await deps.host.isConversationAuthorized(conversationId))) {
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
          const sessionPath = durableSessionPath(conversationId)
          if (
            !deps.sessionIndex.isAuthorizedDurableSession(sessionPath) ||
            deps.sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)
          ) {
            throw new RpcError(404, 'not_found')
          }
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
        (input) => deps.host.setBackgroundConversationModel(input)
      ),
    ],
    [
      'sessions.setThinking',
      mutate(
        z.object({ conversationId: convIdSchema, level: z.string().min(1).max(32) }).strict(),
        ({ conversationId, level }) => deps.host.setConversationThinking(conversationId, level)
      ),
    ],
    [
      'sessions.setOrchestrator',
      mutate(
        setOrchestratorSchema.extend({ conversationId: convIdSchema }).strict(),
        ({ conversationId, ...rest }) => deps.host.setConversationOrchestrator(conversationId, rest)
      ),
    ],
    [
      'sessions.compact',
      mutate(
        z
          .object({ conversationId: convIdSchema, instructions: z.string().max(4000).optional() })
          .strict(),
        ({ conversationId, instructions }) =>
          deps.host.compactConversation(conversationId, instructions)
      ),
    ],
    [
      'sessions.fork',
      mutate(
        z.object({ conversationId: convIdSchema, entryId: z.string().min(1).optional() }).strict(),
        ({ conversationId, entryId }) => deps.host.forkConversation(conversationId, entryId)
      ),
    ],
    [
      'sessions.navigateTree',
      mutate(
        z.object({ conversationId: convIdSchema, entryId: z.string().min(1) }).strict(),
        ({ conversationId, entryId }) => deps.host.navigateConversationTree(conversationId, entryId)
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
          if (
            !deps.sessionIndex.isAuthorizedDurableSession(durableSessionPath(parentConversationId))
          ) {
            throw new RpcError(404, 'not_found')
          }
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
          if (
            !deps.sessionIndex.isAuthorizedDurableSession(durableSessionPath(parentConversationId))
          ) {
            throw new RpcError(404, 'not_found')
          }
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
