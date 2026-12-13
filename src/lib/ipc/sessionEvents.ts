import { z } from 'zod'

// ─── SESSION_EVENT payload ───────────────────────────────────────────────────
// Validate stable event envelopes while leaving Pi-owned payloads opaque.

const sessionEventBaseSchema = z.object({ type: z.string().min(1) }).passthrough()
const requiredOpaqueSchema = z.custom<unknown>((value) => value !== undefined, {
  message: 'Required event field',
})
const sessionEventKnownSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agent_start') }).passthrough(),
  z
    .object({
      type: z.literal('agent_end'),
      messages: z.array(z.unknown()),
      willRetry: z.boolean(),
    })
    .passthrough(),
  z.object({ type: z.literal('agent_settled') }).passthrough(),
  z.object({ type: z.literal('turn_start') }).passthrough(),
  z
    .object({
      type: z.literal('turn_end'),
      message: requiredOpaqueSchema,
      toolResults: z.array(z.unknown()),
    })
    .passthrough(),
  z.object({ type: z.literal('message_start'), message: requiredOpaqueSchema }).passthrough(),
  z
    .object({
      type: z.literal('message_update'),
      message: requiredOpaqueSchema,
      assistantMessageEvent: requiredOpaqueSchema,
    })
    .passthrough(),
  z.object({ type: z.literal('message_end'), message: requiredOpaqueSchema }).passthrough(),
  z
    .object({
      type: z.literal('tool_execution_start'),
      toolCallId: z.string(),
      toolName: z.string(),
      args: requiredOpaqueSchema,
    })
    .passthrough(),
  z
    .object({
      type: z.literal('tool_execution_update'),
      toolCallId: z.string(),
      toolName: z.string(),
      args: requiredOpaqueSchema,
      partialResult: requiredOpaqueSchema,
    })
    .passthrough(),
  z
    .object({
      type: z.literal('tool_execution_end'),
      toolCallId: z.string(),
      toolName: z.string(),
      result: requiredOpaqueSchema,
      isError: z.boolean(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('queue_update'),
      steering: z.array(z.string()),
      followUp: z.array(z.string()),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('compaction_start'),
      reason: z.enum(['manual', 'threshold', 'overflow']),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('compaction_end'),
      reason: z.enum(['manual', 'threshold', 'overflow']),
      result: z.unknown().optional(),
      aborted: z.boolean(),
      willRetry: z.boolean(),
      errorMessage: z.string().optional(),
    })
    .passthrough(),
  z.object({ type: z.literal('entry_appended'), entry: requiredOpaqueSchema }).passthrough(),
  z.object({ type: z.literal('session_info_changed'), name: z.string().optional() }).passthrough(),
  z.object({ type: z.literal('thinking_level_changed'), level: z.string() }).passthrough(),
  z
    .object({
      type: z.literal('auto_retry_start'),
      attempt: z.number(),
      maxAttempts: z.number(),
      delayMs: z.number(),
      errorMessage: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('auto_retry_end'),
      success: z.boolean(),
      attempt: z.number(),
      finalError: z.string().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('summarization_retry_scheduled'),
      attempt: z.number(),
      maxAttempts: z.number(),
      delayMs: z.number(),
      errorMessage: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('summarization_retry_attempt_start'),
      source: z.enum(['branchSummary', 'compaction']),
      reason: z.enum(['manual', 'threshold', 'overflow']).optional(),
    })
    .passthrough(),
  z.object({ type: z.literal('summarization_retry_finished') }).passthrough(),
  z.object({
    type: z.literal('bash_execution_update'),
    id: z.string().optional(),
    delta: z.string(),
  }),
  z
    .object({
      type: z.literal('ui_prompt_start'),
      id: z.string(),
      kind: z.string(),
      title: z.string(),
      conversationId: z.number().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('ui_prompt_end'),
      id: z.string(),
      kind: z.string(),
      title: z.string(),
      conversationId: z.number().optional(),
    })
    .passthrough(),
])

const knownSessionEventTypes: ReadonlySet<string> = new Set(
  sessionEventKnownSchema.options.map((schema) => schema.shape.type.value)
)
const extensionSessionEventSchema = sessionEventBaseSchema.superRefine((event, context) => {
  if (knownSessionEventTypes.has(event.type)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Malformed known session event' })
  }
})

export const sessionEventSchema = z.union([sessionEventKnownSchema, extensionSessionEventSchema])
export type SessionEvent = z.infer<typeof sessionEventSchema>

// ─── SESSION_ERROR payload ───────────────────────────────────────────────────

export const sessionErrorSchema = z.object({
  message: z.string(),
  code: z.string().optional(),
})
export type SessionError = z.infer<typeof sessionErrorSchema>
