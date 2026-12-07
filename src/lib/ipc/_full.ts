/**
 * IPC contract barrel — the Zod schemas for every main↔renderer channel,
 * grouped by domain sections. Deliberately a single file: its one purpose is
 * declaring the IPC contract (declarative schemas, no logic), so it is
 * exempt from the 300-LOC cap like generated surfaces. Domain sections are
 * labeled; grep a section header to find a schema.
 */

/**
 * IPC channel definitions and Zod schemas.
 * All payloads crossing the preload boundary are validated here.
 * Renderer imports types only — never imports electron or node builtins.
 */
import { z } from 'zod'

// Channel names moved to ./channels
export { IPC } from './channels'

export const pickWorkspaceResultSchema = z.object({
  cancelled: z.boolean(),
  path: z.string().optional(),
})
export type PickWorkspaceResult = z.infer<typeof pickWorkspaceResultSchema>

export const appInfoSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  releaseChannel: z.string().min(1).nullable(),
})
export type AppInfo = z.infer<typeof appInfoSchema>

export const sessionPromptSchema = z.object({
  text: z.string().min(1).max(100_000),
  contextPrefix: z.string().min(1).max(100_000).optional(),
})
export type SessionPrompt = z.infer<typeof sessionPromptSchema>

export const sessionBashSchema = z.object({
  command: z.string().min(1).max(100_000),
  excludeFromContext: z.boolean().optional(),
})
export type SessionBash = z.infer<typeof sessionBashSchema>

export const bashExecutionResultSchema = z.object({
  output: z.string(),
  exitCode: z.number().optional(),
  cancelled: z.boolean(),
  truncated: z.boolean(),
  fullOutputPath: z.string().optional(),
})
export type BashExecutionResult = z.infer<typeof bashExecutionResultSchema>

export const setModelSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
})
export type SetModel = z.infer<typeof setModelSchema>

export const setThinkingSchema = z.object({
  level: z.string(),
})
export type SetThinking = z.infer<typeof setThinkingSchema>

export const sessionListOptionsSchema = z
  .object({
    query: z.string().max(500).optional(),
    sortBy: z.enum(['created', 'updated']).optional(),
    groupBy: z.enum(['workspace', 'time']).optional(),
    showRecent: z.boolean().optional(),
    recentDays: z.number().int().positive().max(365).optional(),
    workspacePath: z.string().min(1).optional(),
    limit: z.number().int().positive().max(500).optional(),
    offset: z.number().int().nonnegative().max(100_000).optional(),
  })
  .optional()
  .default({})
export type SessionListOptions = z.infer<typeof sessionListOptionsSchema>

export const openSessionSchema = z.object({
  path: z.string().min(1),
})
export type OpenSession = z.infer<typeof openSessionSchema>

/**
 * Sub-session task id validation: must be a single relative path segment.
 * Catches path-traversal attempts (`../`, `..\\`, NUL) and absolute paths
 * before they reach `fs.readdirSync`. The actual pi-task ID format
 * (`xxxxxxxx-xxxx`, lowercase alphanumeric) is a subset of this.
 */
const SAFE_TASK_ID = /^[A-Za-z0-9._-]{1,80}$/

export const resolveSubSessionPathSchema = z.object({
  cwd: z.string().min(1),
  taskId: z.string().regex(SAFE_TASK_ID, 'invalid taskId'),
})
export type ResolveSubSessionPath = z.infer<typeof resolveSubSessionPathSchema>

export const readTaskSessionHistorySchema = z.object({
  cwd: z.string().min(1),
})
export type ReadTaskSessionHistory = z.infer<typeof readTaskSessionHistorySchema>

export const sessionMessagesRequestSchema = z.object({
  path: z.string().min(1),
  /** Maximum rendered messages to return. Main caps this defensively. */
  limit: z.number().int().positive().max(500).optional(),
  /** Return the page immediately before this rendered message entry id. */
  beforeEntryId: z.string().min(1).optional(),
  /** Read the branch ending at this entry instead of the file's last entry. */
  leafId: z.string().min(1).optional(),
})
export type SessionMessagesRequest = z.infer<typeof sessionMessagesRequestSchema>

export const newSessionSchema = z
  .object({
    cwd: z.string().min(1).optional(),
    mode: z.enum(['local', 'worktree']).optional().default('local'),
    baseBranch: z.string().min(1).optional(),
  })
  .optional()
  .default({})
export type NewSession = z.infer<typeof newSessionSchema>

export const gitBranchSchema = z.object({
  cwd: z.string().min(1),
})
export type GitBranchRequest = z.infer<typeof gitBranchSchema>

export const sessionStatsSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  cost: z.number(),
  contextUsagePercent: z.number().nullable(),
  /** Tokens currently in the context window (current sub-session, not cumulative). */
  contextTokens: z.number().nullable(),
  /** Context window size in tokens. */
  contextWindow: z.number().nullable(),
  sessionFile: z.string().nullable(),
  sessionId: z.string().nullable(),
  isStreaming: z.boolean(),
})
export type SessionStats = z.infer<typeof sessionStatsSchema>

// ─── Workspace + session index ─────────────────────────────────────────────

export const workspaceInfoSchema = z.object({
  path: z.string(),
  displayName: z.string(),
  lastOpenedAt: z.string().nullable(),
  sessionCount: z.number(),
})
export type WorkspaceInfo = z.infer<typeof workspaceInfoSchema>

export const sessionListItemSchema = z.object({
  path: z.string(),
  id: z.string(),
  cwd: z.string(),
  workspacePath: z.string(),
  workspaceName: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messageCount: z.number(),
  firstMessage: z.string(),
  parentSessionPath: z.string().nullable(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  cost: z.number(),
  entryCount: z.number(),
  branchCount: z.number(),
  lastModel: z.string(),
  active: z.boolean(),
})
export type SessionListItem = z.infer<typeof sessionListItemSchema>

export const gitBranchInfoSchema = z.object({
  branch: z.string().nullable(),
})
export type GitBranchInfo = z.infer<typeof gitBranchInfoSchema>

export const workspaceSummaryRequestSchema = z.object({
  cwd: z.string().min(1),
})
export type WorkspaceSummaryRequest = z.infer<typeof workspaceSummaryRequestSchema>

export const workspaceSummaryInfoSchema = z.object({
  cwd: z.string(),
  displayName: z.string(),
  branch: z.string().nullable(),
  lastModifiedAt: z.string().nullable(),
})
export type WorkspaceSummaryInfo = z.infer<typeof workspaceSummaryInfoSchema>

export const workspaceTrustRequestSchema = z.object({
  cwd: z.string().min(1),
  trusted: z.boolean(),
})
export type WorkspaceTrustRequest = z.infer<typeof workspaceTrustRequestSchema>

export const workspaceTrustResultSchema = z.object({
  cwd: z.string(),
  trusted: z.boolean(),
  trustedAt: z.string().nullable(),
})
export type WorkspaceTrustResult = z.infer<typeof workspaceTrustResultSchema>

export const pathProtectionRequestSchema = z.object({
  path: z.string().min(1),
  workspacePath: z.string().nullable().optional(),
})
export type PathProtectionRequest = z.infer<typeof pathProtectionRequestSchema>

export const pathProtectionResultSchema = z.object({
  protected: z.boolean(),
  level: z.enum(['hard', 'soft', 'scope']).nullable(),
  rule: z.string().nullable(),
  reason: z.string().nullable(),
})
export type PathProtectionResult = z.infer<typeof pathProtectionResultSchema>

export const diagnosticsBundleSchema = z.object({
  generatedAt: z.string(),
  app: z.record(z.unknown()),
  runtime: z.record(z.unknown()),
  workspace: z.record(z.unknown()),
  sidecar: z.record(z.unknown()),
  resources: z.record(z.unknown()).nullable(),
  git: z.record(z.unknown()).nullable(),
  database: z.record(z.unknown()),
  notes: z.array(z.string()),
})
export type DiagnosticsBundle = z.infer<typeof diagnosticsBundleSchema>

// ─── Customizations inventory ───────────────────────────────────────────────

export const customizationTypeSchema = z.enum([
  'extensions',
  'skills',
  'prompts',
  'themes',
  'packages',
])
export type CustomizationType = z.infer<typeof customizationTypeSchema>

export const customizationScopeSchema = z.enum(['user', 'project', 'temporary'])
export type CustomizationScope = z.infer<typeof customizationScopeSchema>

export const customizationOriginSchema = z.enum(['top-level', 'package', 'settings'])
export type CustomizationOrigin = z.infer<typeof customizationOriginSchema>

export const resourceRiskLevelSchema = z.enum(['low', 'medium', 'high'])
export type ResourceRiskLevel = z.infer<typeof resourceRiskLevelSchema>

export const customizationItemSchema = z.object({
  id: z.string(),
  type: customizationTypeSchema,
  name: z.string(),
  description: z.string().optional(),
  argumentHint: z.string().optional(),
  path: z.string().nullable(),
  scope: customizationScopeSchema,
  origin: customizationOriginSchema,
  source: z.string(),
  enabled: z.boolean(),
  packageSource: z.string().optional(),
  warning: z.string().optional(),
  /** ISO timestamp of the resource file's last modification, when available */
  lastModifiedAt: z.string().nullable().optional(),
  /** Risk classification: extensions/packages that run arbitrary code are 'high' */
  riskLevel: resourceRiskLevelSchema.optional(),
  /** Effective status when the durable runtime is selected (omitted on the SDK path). */
  durableStatus: z.enum(['active', 'partial', 'inactive']).optional(),
})
export type CustomizationItem = z.infer<typeof customizationItemSchema>

export const customizationDiagnosticSchema = z.object({
  type: z.enum(['error', 'warning', 'info']),
  message: z.string(),
  path: z.string().optional(),
  scope: customizationScopeSchema.optional(),
})
export type CustomizationDiagnostic = z.infer<typeof customizationDiagnosticSchema>

export const workbenchContextSchema = z.object({
  visibleFile: z.string().nullable(),
  visibleFileAbs: z.string().nullable(),
  // Renderer caps its snippets at this size; enforced here so the prompt prefix
  // does not depend on renderer discipline.
  terminalOutput: z.string().max(2_000).nullable(),
})
export type WorkbenchContextPayload = z.infer<typeof workbenchContextSchema>

export const setExtensionEnabledRequestSchema = z.object({
  /** Unique extension ID (matching CustomizationItem.id) */
  id: z.string().min(1),
  /** Whether the extension should be enabled */
  enabled: z.boolean(),
})
export type SetExtensionEnabledRequest = z.infer<typeof setExtensionEnabledRequestSchema>

export const customizationsInventorySchema = z.object({
  cwd: z.string().nullable(),
  workspaceTrusted: z.boolean(),
  runtime: z.enum(['sdk', 'durable']).optional(),
  items: z.array(customizationItemSchema),
  diagnostics: z.array(customizationDiagnosticSchema),
})
export type CustomizationsInventory = z.infer<typeof customizationsInventorySchema>

export const packageOperationRequestSchema = z.object({
  source: z.string().trim().min(1).max(2_000),
  scope: z.enum(['user', 'project']),
})
export type PackageOperationRequest = z.infer<typeof packageOperationRequestSchema>

export const packageOperationResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
})
export type PackageOperationResult = z.infer<typeof packageOperationResultSchema>

export const sessionHistoryToolCardSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()),
  output: z.string(),
  isError: z.boolean(),
  streaming: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
  startedAt: z.number().optional(),
})
export type SessionHistoryToolCard = z.infer<typeof sessionHistoryToolCardSchema>

export const sessionHistoryMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  thinking: z.string().optional(),
  toolCards: z.array(sessionHistoryToolCardSchema),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
  totalTokens: z.number().optional(),
  durationMs: z.number().optional(),
  cost: z.number().optional(),
  streaming: z.boolean().optional(),
  /**
   * Epoch ms of the message itself, when the file recorded one. Live events carry the same value
   * for the same message, which is what lets a history load recognise a message it already
   * rendered live instead of showing it twice.
   */
  timestamp: z.number().optional(),
  /** Display name of the model that produced this message */
  modelName: z.string().optional(),
})
export type SessionHistoryMessage = z.infer<typeof sessionHistoryMessageSchema>

export const sessionHistoryPageSchema = z.object({
  messages: z.array(sessionHistoryMessageSchema),
  hasMoreBefore: z.boolean(),
  nextBeforeEntryId: z.string().nullable(),
  limit: z.number(),
})
export type SessionHistoryPage = z.infer<typeof sessionHistoryPageSchema>

export const remoteSessionUpdateSchema = sessionHistoryPageSchema.extend({
  sessionFile: z.string(),
  updatedAt: z.number(),
})
export type RemoteSessionUpdate = z.infer<typeof remoteSessionUpdateSchema>

// ─── Sub-agent file artifacts ───────────────────────────────────────────────

export const subagentArtifactStatusSchema = z.enum(['running', 'completed', 'failed'])
export const subagentArtifactSchema = z.object({
  id: z.string(),
  taskId: z.string().optional(),
  conversationId: z.string().optional(),
  agent: z.string(),
  prompt: z.string(),
  context: z.string(),
  result: z.string().nullable(),
  status: subagentArtifactStatusSchema,
  createdAt: z.number(),
  completedAt: z.number().nullable(),
  filePath: z.string(),
})
export type SubagentArtifact = z.infer<typeof subagentArtifactSchema>

export const todoListItemSchema = z.object({
  text: z.string(),
  checked: z.boolean(),
})
export const todoListFileSchema = z.object({
  source: z.string(),
  openCount: z.number(),
  items: z.array(todoListItemSchema),
})
export type TodoListFile = z.infer<typeof todoListFileSchema>

export const artifactUpdateSchema = z.object({
  artifacts: z.array(subagentArtifactSchema),
  todoFiles: z.array(todoListFileSchema).default([]),
  timestamp: z.number(),
})
export type ArtifactUpdate = z.infer<typeof artifactUpdateSchema>

// ─── Provider info ───────────────────────────────────────────────────────────

export const providerInfoSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  configured: z.boolean(),
  modelCount: z.number(),
  source: z.string().optional(),
  credentialType: z.enum(['api_key', 'oauth', 'env', 'other']).optional(),
  authMethods: z.array(z.enum(['api_key', 'oauth'])).default([]),
  /** Set when a credential is still stored under this provider's renamed (legacy) id. */
  legacyCredentialId: z.string().optional(),
})
export type ProviderInfo = z.infer<typeof providerInfoSchema>

// OAuth login event streamed from main → renderer during login flow
const providerWebUrlSchema = z.string().refine((value) => {
  if (!URL.canParse(value)) return false
  return ['http:', 'https:'].includes(new URL(value).protocol)
})

export const providerLoginEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    url: providerWebUrlSchema,
    instructions: z.string().optional(),
  }),
  z.object({ type: z.literal('progress'), message: z.string() }),
  z.object({
    type: z.literal('prompt'),
    message: z.string(),
    placeholder: z.string().optional(),
    allowEmpty: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('select'),
    message: z.string(),
    options: z.array(z.object({ id: z.string(), label: z.string() })),
  }),
  z.object({
    type: z.literal('device_code'),
    verificationUri: providerWebUrlSchema,
    userCode: z.string(),
    intervalSeconds: z.number().optional(),
    expiresInSeconds: z.number().optional(),
  }),
  z.object({ type: z.literal('success') }),
  z.object({ type: z.literal('error'), message: z.string() }),
])
export type ProviderLoginEvent = z.infer<typeof providerLoginEventSchema>

export const setProviderKeySchema = z.object({
  provider: z.string().min(1),
  apiKey: z.string().min(1),
})
export type SetProviderKey = z.infer<typeof setProviderKeySchema>

export const removeProviderKeySchema = z.object({
  provider: z.string().min(1),
})
export type RemoveProviderKey = z.infer<typeof removeProviderKeySchema>

export const loginProviderSchema = z.object({
  providerId: z.string().min(1),
})
export type LoginProvider = z.infer<typeof loginProviderSchema>

export const logoutProviderSchema = z.object({
  providerId: z.string().min(1),
})
export type LogoutProvider = z.infer<typeof logoutProviderSchema>

export const resolveProviderPromptSchema = z.object({
  providerId: z.string().min(1),
  value: z.string(),
})
export type ResolveProviderPrompt = z.infer<typeof resolveProviderPromptSchema>

// ─── Custom provider ─────────────────────────────────────────────────────────

/** Valid provider ID: lowercase letters, numbers, hyphens, underscores; must start with letter/digit */
export const CUSTOM_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]*$/

export const customProviderModelSchema = z.object({
  /** Model identifier sent to the API */
  id: z.string().min(1, 'Model ID is required'),
  /** Human-readable display name (falls back to id when omitted) */
  name: z.string().optional(),
})
export type CustomProviderModel = z.infer<typeof customProviderModelSchema>

export const customProviderSchema = z.object({
  /** Provider identifier — written as the key in models.json */
  id: z
    .string()
    .regex(CUSTOM_PROVIDER_ID_RE, 'Lowercase letters, numbers, hyphens, or underscores'),
  /** Optional human-readable name shown in model selector */
  name: z.string().optional(),
  /** OpenAI-compatible base URL (e.g. https://api.myprovider.com/v1) */
  baseUrl: z.string().url('Must be a valid URL'),
  /** API key — stored in models.json; leave empty to rely on headers or env vars */
  apiKey: z.string().optional(),
  /** At least one model must be declared */
  models: z.array(customProviderModelSchema).min(1, 'Add at least one model'),
  /** Optional extra request headers (key → value) */
  headers: z.record(z.string(), z.string()).optional(),
})
export type CustomProvider = z.infer<typeof customProviderSchema>

export const removeCustomProviderSchema = z.object({
  id: z.string().min(1),
})
export type RemoveCustomProvider = z.infer<typeof removeCustomProviderSchema>

/** Summary of a custom provider as stored in models.json */
export const customProviderInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  baseUrl: z.string(),
  modelCount: z.number(),
  hasApiKey: z.boolean(),
})
export type CustomProviderInfo = z.infer<typeof customProviderInfoSchema>

// ─── Model info ─────────────────────────────────────────────────────────────

export const modelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  reasoning: z.boolean(),
  contextWindow: z.number(),
})
export type ModelInfo = z.infer<typeof modelInfoSchema>

// ─── SESSION_READY payload ───────────────────────────────────────────────────

export const sessionReadySchema = z.object({
  cwd: z.string(),
  sessionFile: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionName: z.string().nullable(),
  model: modelInfoSchema.nullable(),
  thinkingLevel: z.string().nullable(),
  runtime: z.enum(['sdk', 'durable']).optional(),
})
export type SessionReady = z.infer<typeof sessionReadySchema>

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
    })
    .passthrough(),
  z
    .object({
      type: z.literal('ui_prompt_end'),
      id: z.string(),
      kind: z.string(),
      title: z.string(),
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

// ─── Session name ────────────────────────────────────────────────────────────

export const setSessionNameSchema = z.object({
  name: z.string().min(1).max(200),
})
export type SetSessionName = z.infer<typeof setSessionNameSchema>

export const compactSessionSchema = z
  .object({
    customInstructions: z.string().min(1).max(2_000).optional(),
  })
  .optional()
  .default({})
export type CompactSession = z.infer<typeof compactSessionSchema>

export const sessionInfoSchema = z.object({
  sessionFile: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionName: z.string().nullable(),
  model: z
    .object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      reasoning: z.boolean(),
      contextWindow: z.number(),
    })
    .nullable(),
  thinkingLevel: z.string().nullable(),
  messageCount: z.number().int().nonnegative(),
  contextUsagePercent: z.number().nullable(),
  contextTokens: z.number().nullable(),
  contextWindow: z.number().nullable(),
})
export type SessionInfo = z.infer<typeof sessionInfoSchema>

export const forkSessionSchema = z.object({
  entryId: z.string().min(1),
})
export type ForkSession = z.infer<typeof forkSessionSchema>

/**
 * Move the session leaf to an entry in the same session file (Pi's tree
 * navigation). Unlike fork, no new session file is created and the abandoned
 * branch stays in the JSONL.
 */
export const navigateSessionTreeRequestSchema = z.object({
  path: z.string().min(1),
  entryId: z.string().min(1),
})
export type NavigateSessionTreeRequest = z.infer<typeof navigateSessionTreeRequestSchema>

export const navigateSessionTreeResultSchema = z.object({
  cancelled: z.boolean(),
  leafId: z.string().nullable(),
  /** Text of the target user message, so the composer can offer it for editing. */
  editorText: z.string().optional(),
})
export type NavigateSessionTreeResult = z.infer<typeof navigateSessionTreeResultSchema>

// ─── Session tree ────────────────────────────────────────────────────────────

export const TREE_ENTRY_TYPES = [
  'message',
  'compaction',
  'branch_summary',
  'label',
  'model_change',
  'session_info',
  'thinking_level_change',
] as const
export type TreeEntryType = (typeof TREE_ENTRY_TYPES)[number]

/** A single node in the session tree — maps to one JSONL entry (minus session header). */
export const treeEntryNodeSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  type: z.enum(TREE_ENTRY_TYPES),
  timestamp: z.string(),
  /** Human-readable one-line summary for display in the tree view. */
  summary: z.string().optional(),
  /** Compaction: tokens freed. */
  tokensBefore: z.number().optional(),
  /** Compaction: why it triggered. */
  compactionReason: z.string().optional(),
  /** Label: the entry this label is attached to. */
  targetId: z.string().optional(),
  /** Message: user/assistant. */
  role: z.enum(['user', 'assistant']).optional(),
  /** Message: first ~80 chars of content. */
  contentPreview: z.string().optional(),
  /** Model change: the model id. */
  modelId: z.string().optional(),
  /** Session info: display name. */
  name: z.string().optional(),
})
export type TreeEntryNode = z.infer<typeof treeEntryNodeSchema>

/** Metadata about a branching point in the session tree. */
export const forkPointSchema = z.object({
  entryId: z.string(),
  /** Leaf IDs of all child branches from this fork point. */
  childLeaves: z.array(z.string()),
  branchCount: z.number().int(),
})
export type ForkPoint = z.infer<typeof forkPointSchema>

/** One branch = a linear path from root entry to a leaf entry. */
export const branchSchema = z.object({
  leafId: z.string(),
  /** Entries ordered from root to leaf. */
  nodes: z.array(treeEntryNodeSchema),
})
export type Branch = z.infer<typeof branchSchema>

export const sessionTreeRequestSchema = z.object({
  path: z.string().min(1),
  /** Mark this entry as the current leaf instead of the file's last entry. */
  leafId: z.string().min(1).optional(),
})
export type SessionTreeRequest = z.infer<typeof sessionTreeRequestSchema>

export const sessionTreeResponseSchema = z.object({
  sessionPath: z.string(),
  branches: z.array(branchSchema),
  forkPoints: z.array(forkPointSchema),
  activeLeafId: z.string().nullable(),
})
export type SessionTreeResponse = z.infer<typeof sessionTreeResponseSchema>

// ─── Trajectory ledger ──────────────────────────────────────────────────────

/** One row of the trajectory ledger: the branch the session is on, in
 * conversation order, with the indexer's per-entry metrics. `entryId` links
 * back to the conversation and the session map. */
export const trajectoryRowSchema = z.object({
  entryId: z.string(),
  parentId: z.string().nullable(),
  type: z.enum(TREE_ENTRY_TYPES),
  role: z.enum(['user', 'assistant']).nullable(),
  timestamp: z.string(),
  preview: z.string(),
  /** Compaction only: tokens freed from context. */
  freedTokens: z.number().int().nullable(),
  /** Messages can jump to the conversation; metadata rows cannot. */
  navigable: z.boolean(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cacheReadTokens: z.number().int(),
  cacheWriteTokens: z.number().int(),
  totalTokens: z.number().int(),
  durationMs: z.number(),
  cost: z.number(),
})
export type TrajectoryRow = z.infer<typeof trajectoryRowSchema>

export const sessionTrajectoryResponseSchema = z.object({
  sessionPath: z.string(),
  activeLeafId: z.string().nullable(),
  rows: z.array(trajectoryRowSchema),
})
export type SessionTrajectoryResponse = z.infer<typeof sessionTrajectoryResponseSchema>

// ─── PTY schemas ────────────────────────────────────────────────────────────

export const ptyCreateSchema = z.object({
  cwd: z.string(),
  cols: z.number().int().min(1).max(512),
  rows: z.number().int().min(1).max(256),
})
export type PtyCreate = z.infer<typeof ptyCreateSchema>

export const ptyWriteSchema = z.object({
  id: z.string(),
  data: z.string(),
})
export type PtyWrite = z.infer<typeof ptyWriteSchema>

export const ptyResizeSchema = z.object({
  id: z.string(),
  cols: z.number().int().min(1).max(512),
  rows: z.number().int().min(1).max(256),
})
export type PtyResize = z.infer<typeof ptyResizeSchema>

export const ptyCloseSchema = z.object({ id: z.string() })
export type PtyClose = z.infer<typeof ptyCloseSchema>

// PTY event payloads (main → renderer)
export const ptyDataSchema = z.object({ id: z.string(), data: z.string() })
export type PtyData = z.infer<typeof ptyDataSchema>

export const ptyExitSchema = z.object({ id: z.string(), code: z.number() })
export type PtyExit = z.infer<typeof ptyExitSchema>

// ─── Output log ─────────────────────────────────────────────────────────────

export const outputLineSchema = z.object({
  level: z.enum(['info', 'warn', 'error']),
  text: z.string(),
  ts: z.number(),
})
export type OutputLine = z.infer<typeof outputLineSchema>

// ─── Preferences ────────────────────────────────────────────────────────────

export const getPrefSchema = z.object({ key: z.string().min(1).max(100) })
export type GetPref = z.infer<typeof getPrefSchema>

export const setPrefSchema = z.object({
  key: z.string().min(1).max(100),
  value: z.string().max(10_000),
})

// ─── Remote surface (Settings → Remote; the PWA is the phone-side client) ───

export const remoteDeviceSchema = z.object({
  id: z.number(),
  name: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
})
export type RemoteDevice = z.infer<typeof remoteDeviceSchema>

export const remoteStatusSchema = z.object({
  enabled: z.boolean(),
  port: z.number().nullable(),
  devices: z.array(remoteDeviceSchema),
})
export type RemoteStatus = z.infer<typeof remoteStatusSchema>

export const remoteSetEnabledRequestSchema = z.object({ enabled: z.boolean() }).strict()
export type RemoteSetEnabledRequest = z.infer<typeof remoteSetEnabledRequestSchema>

export const remotePairStartSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  expiresAt: z.number(),
})
export type RemotePairStart = z.infer<typeof remotePairStartSchema>

export const remoteRevokeRequestSchema = z.object({ id: z.number().int().positive() }).strict()
export type RemoteRevokeRequest = z.infer<typeof remoteRevokeRequestSchema>
export type SetPref = z.infer<typeof setPrefSchema>

export const playSoundEffectSchema = z.object({
  sound: z.string().min(1).max(50),
})
export type PlaySoundEffectRequest = z.infer<typeof playSoundEffectSchema>

export const piUpdateCheckResultSchema = z.object({
  currentVersion: z.string(),
  latestVersion: z.string().nullable(),
  packageName: z.string().nullable(),
  updateAvailable: z.boolean(),
  checkedAt: z.string(),
  error: z.string().nullable(),
})
export type PiUpdateCheckResult = z.infer<typeof piUpdateCheckResultSchema>

export const piUpdateInstallResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
  /**
   * True when the install updated a file under node_modules and a full app
   * restart is required for the new Pi version to take effect.
   */
  requiresRestart: z.boolean().default(false),
  /** Translated, user-facing message — useful when `ok: false`. */
  message: z.string().optional(),
})
export type PiUpdateInstallResult = z.infer<typeof piUpdateInstallResultSchema>

// ─── Git source control schemas ──────────────────────────────────────────────────

export const gitChangedFileSchema = z.object({
  path: z.string(),
  /** Single character git status code */
  status: z.enum(['M', 'A', 'D', 'R', '?', 'U']),
  /** True if this change is in the staging index */
  staged: z.boolean(),
  added: z.number(),
  removed: z.number(),
})
export type GitChangedFile = z.infer<typeof gitChangedFileSchema>

export const gitOperationSchema = z.enum(['none', 'merge', 'rebase', 'cherry-pick'])
export type GitOperation = z.infer<typeof gitOperationSchema>

export const gitStatusResultSchema = z.object({
  branch: z.string(),
  upstream: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  isDetached: z.boolean(),
  hasConflicts: z.boolean(),
  operation: gitOperationSchema,
  stashCount: z.number(),
  totalAdded: z.number(),
  totalRemoved: z.number(),
  files: z.array(gitChangedFileSchema),
})
export type GitStatusResult = z.infer<typeof gitStatusResultSchema>

export const gitFileDiffSchema = z.object({
  path: z.string(),
  /** Raw unified diff string from `git diff` — fallback for patch-only rendering. */
  rawPatch: z.string(),
  oldContent: z.string().optional(),
  newContent: z.string().optional(),
  totalAdded: z.number(),
  totalRemoved: z.number(),
  isNew: z.boolean(),
  isDeleted: z.boolean(),
})
export type GitFileDiff = z.infer<typeof gitFileDiffSchema>

export const gitDiffRequestSchema = z.object({
  path: z.string(),
  cwd: z.string().optional(),
  scope: z.enum(['unstaged', 'staged', 'branch', 'auto']).optional(),
  baseBranch: z.string().optional(),
})
export type GitDiffRequest = z.infer<typeof gitDiffRequestSchema>

export const gitStageSchema = z.object({ path: z.string() })
export type GitStageRequest = z.infer<typeof gitStageSchema>

export const gitUnstageSchema = z.object({ path: z.string() })
export type GitUnstageRequest = z.infer<typeof gitUnstageSchema>

export const gitCommitSchema = z.object({
  /** File paths to stage and commit (never empty) */
  paths: z.array(z.string()).min(1),
  message: z.string().min(1),
  push: z.boolean().default(false),
  amend: z.boolean().default(false),
  signoff: z.boolean().default(false),
})
export type GitCommitRequest = z.infer<typeof gitCommitSchema>

export const gitDiscardSchema = z.object({ path: z.string() })
export type GitDiscardRequest = z.infer<typeof gitDiscardSchema>

// ─── Phase 3: Scoped diffs & hunk operations ────────────────────────────────

export const gitStagedDiffRequestSchema = z
  .object({ cwd: z.string().optional() })
  .optional()
  .default({})
export type GitStagedDiffRequest = z.infer<typeof gitStagedDiffRequestSchema>

export const gitBranchDiffRequestSchema = z.object({
  baseBranch: z.string().optional(),
  cwd: z.string().optional(),
})
export type GitBranchDiffRequest = z.infer<typeof gitBranchDiffRequestSchema>

export const gitBranchBaseResultSchema = z.object({
  base: z.string(),
})
export type GitBranchBaseResult = z.infer<typeof gitBranchBaseResultSchema>

export const gitHunkActionSchema = z.object({
  path: z.string().min(1),
  hunkPatch: z.string().min(1),
  cwd: z.string().optional(),
})
export type GitHunkActionRequest = z.infer<typeof gitHunkActionSchema>

export const gitSyncActionSchema = z.enum(['fetch', 'pull', 'pull-rebase', 'push'])
export type GitSyncAction = z.infer<typeof gitSyncActionSchema>

export const gitSyncSchema = z.object({ action: gitSyncActionSchema })
export type GitSyncRequest = z.infer<typeof gitSyncSchema>

export const gitSyncResultSchema = z.object({
  ok: z.boolean(),
  action: gitSyncActionSchema,
  output: z.string(),
})
export type GitSyncResult = z.infer<typeof gitSyncResultSchema>

// ─── Agent post-tool review schemas ─────────────────────────────────────────

export const agentReviewChangeStatusSchema = z.enum(['created', 'modified', 'deleted'])
export type AgentReviewChangeStatus = z.infer<typeof agentReviewChangeStatusSchema>

/** One keepable/revertable region of a modified file, with 1-based line starts. */
export const agentReviewHunkSchema = z.object({
  index: z.number(),
  beforeStart: z.number(),
  afterStart: z.number(),
  added: z.number(),
  removed: z.number(),
})
export type AgentReviewHunk = z.infer<typeof agentReviewHunkSchema>

export const agentReviewChangeSchema = z.object({
  id: z.string(),
  path: z.string(),
  toolCallId: z.string(),
  toolName: z.string(),
  status: agentReviewChangeStatusSchema,
  createdAt: z.number(),
  diff: z.string(),
  beforeContent: z.string().nullable(),
  afterContent: z.string().nullable(),
  totalAdded: z.number(),
  totalRemoved: z.number(),
  truncated: z.boolean(),
  /** Empty for created/deleted files and for truncated diffs — those stay whole-file. */
  hunks: z.array(agentReviewHunkSchema),
})
export type AgentReviewChange = z.infer<typeof agentReviewChangeSchema>

export const agentReviewSummarySchema = z.object({
  changes: z.array(agentReviewChangeSchema),
})
export type AgentReviewSummary = z.infer<typeof agentReviewSummarySchema>

export const agentReviewChangeRequestSchema = z.object({ id: z.string().min(1) })

export const agentReviewHunkRequestSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().min(0),
})
export type AgentReviewChangeRequest = z.infer<typeof agentReviewChangeRequestSchema>

export const agentReviewClearRequestSchema = z
  .object({ cwd: z.string().min(1).optional() })
  .optional()
  .default({})
export type AgentReviewClearRequest = z.infer<typeof agentReviewClearRequestSchema>

export const gitBranchRefSchema = z.object({
  name: z.string(),
  label: z.string(),
  commit: z.string(),
  current: z.boolean(),
  remote: z.boolean(),
})
export type GitBranchRef = z.infer<typeof gitBranchRefSchema>

export const gitStashEntrySchema = z.object({
  index: z.number(),
  hash: z.string(),
  message: z.string(),
  date: z.string(),
})
export type GitStashEntry = z.infer<typeof gitStashEntrySchema>

export const gitRefsResultSchema = z.object({
  branches: z.array(gitBranchRefSchema),
  stashes: z.array(gitStashEntrySchema),
})
export type GitRefsResult = z.infer<typeof gitRefsResultSchema>

export const gitCheckoutBranchSchema = z.object({ branch: z.string().min(1) })
export type GitCheckoutBranchRequest = z.infer<typeof gitCheckoutBranchSchema>

export const gitCheckoutBranchResultSchema = z.object({
  ok: z.boolean(),
  branch: z.string(),
  output: z.string(),
})
export type GitCheckoutBranchResult = z.infer<typeof gitCheckoutBranchResultSchema>

export const gitCreateBranchSchema = z.object({
  name: z.string().min(1).max(200),
})
export type GitCreateBranchRequest = z.infer<typeof gitCreateBranchSchema>

export const gitStashActionSchema = z.object({
  index: z.number().int().nonnegative(),
})
export type GitStashActionRequest = z.infer<typeof gitStashActionSchema>

export const gitCreateBranchResultSchema = z.object({
  ok: z.boolean(),
  name: z.string(),
  output: z.string(),
})
export type GitCreateBranchResult = z.infer<typeof gitCreateBranchResultSchema>

export const gitStashActionResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
})
export type GitStashActionResult = z.infer<typeof gitStashActionResultSchema>

export const gitHistoryCommitSchema = z.object({
  hash: z.string(),
  shortHash: z.string(),
  parentHashes: z.array(z.string()),
  message: z.string(),
  date: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  refs: z.string(),
  graph: z.string(), // ASCII graph line from git log --graph (kept for backwards compat)
  stats: z.string(), // File change stats from git show --stat
})
export type GitHistoryCommit = z.infer<typeof gitHistoryCommitSchema>

/**
 * A single cell in the commit graph at a column position.
 */
export const gitGraphColumnSchema = z.object({
  col: z.number(),
  char: z.string(), // '*', '|', '/', '\\', ' ', '.', '-', '_'
})
export type GitGraphColumn = z.infer<typeof gitGraphColumnSchema>

/**
 * A row in the commit graph — corresponds to one output line from `git log --graph`.
 * commitHash is present for commit rows, absent for graph-only continuation rows.
 */
export const gitGraphRowSchema = z.object({
  columns: z.array(gitGraphColumnSchema),
  commitHash: z.string().optional(),
})
export type GitGraphRow = z.infer<typeof gitGraphRowSchema>

export const gitHistoryRequestSchema = z
  .object({
    query: z.string().optional().default(''),
    limit: z.number().int().min(1).max(200).optional().default(100),
  })
  .optional()
  .default({})
export type GitHistoryRequest = z.infer<typeof gitHistoryRequestSchema>

export const gitHistoryResultSchema = z.object({
  commits: z.array(gitHistoryCommitSchema),
  graphRows: z.array(gitGraphRowSchema),
})
export type GitHistoryResult = z.infer<typeof gitHistoryResultSchema>

export const gitCommitDiffRequestSchema = z.object({
  hash: z.string().min(1),
  path: z.string().optional(),
  cwd: z.string().optional(),
})
export type GitCommitDiffRequest = z.infer<typeof gitCommitDiffRequestSchema>

export const generateCommitMessageResultSchema = z.object({
  message: z.string(),
})
export type GenerateCommitMessageResult = z.infer<typeof generateCommitMessageResultSchema>

// ─── File tree schema ──────────────────────────────────────────────────

/** Recursive type — validated with z.lazy() */
export type FileTreeNode = {
  name: string
  /** Path relative to workspace root */
  path: string
  isDir: boolean
  /** Git status indicator: M=modified, A=added, D=deleted, R=renamed */
  changeType?: 'M' | 'A' | 'D' | 'R'
  children?: FileTreeNode[]
}

export const fileTreeNodeSchema: z.ZodType<FileTreeNode> = z.lazy(() =>
  z.object({
    name: z.string(),
    path: z.string(),
    isDir: z.boolean(),
    changeType: z.enum(['M', 'A', 'D', 'R']).optional(),
    children: z.array(fileTreeNodeSchema).optional(),
  })
)

export const fileTreeResultSchema = z.object({
  rootName: z.string(),
  children: z.array(fileTreeNodeSchema),
})
export type FileTreeResult = z.infer<typeof fileTreeResultSchema>

// ─── File content ───────────────────────────────────────────────────────────

export const readFileRequestSchema = z.object({
  /** Path relative to workspace cwd — validated against cwd in Electron main */
  path: z.string().min(1),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type ReadFileRequest = z.infer<typeof readFileRequestSchema>

export const writeFileRequestSchema = z.object({
  /** Path relative to workspace cwd — validated against cwd in Electron main */
  path: z.string().min(1),
  content: z.string(),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type WriteFileRequest = z.infer<typeof writeFileRequestSchema>

export const deleteFileRequestSchema = z.object({
  /** Path relative to workspace cwd — validated against cwd in Electron main */
  path: z.string().min(1),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type DeleteFileRequest = z.infer<typeof deleteFileRequestSchema>

export const renameFileRequestSchema = z.object({
  /** Path relative to workspace cwd */
  path: z.string().min(1),
  newName: z.string().min(1).max(255),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type RenameFileRequest = z.infer<typeof renameFileRequestSchema>

export const copyFileRequestSchema = z.object({
  /** Source path relative to workspace cwd */
  path: z.string().min(1),
  /**
   * Target path relative to workspace cwd. If absent, the file is
   * copied to its sibling with a "-copy" suffix.
   */
  target: z.string().min(1).optional(),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type CopyFileRequest = z.infer<typeof copyFileRequestSchema>

export const deleteFileResultSchema = z.object({
  trashed: z.boolean(),
})
export type DeleteFileResult = z.infer<typeof deleteFileResultSchema>

export const fileContentSchema = z.object({
  content: z.string(),
  /** Byte size of the file */
  size: z.number(),
  /** True when file was larger than the read limit and content was cut */
  truncated: z.boolean(),
})
export type FileContent = z.infer<typeof fileContentSchema>

// ─── Format file (Biome) ───────────────────────────────────────────────────────

export const formatFileRequestSchema = z.object({
  /** Path relative to workspace cwd */
  path: z.string().min(1),
  /** Optional workspace cwd override; falls back to threadCwdRegistry when omitted */
  cwd: z.string().optional(),
})
export type FormatFileRequest = z.infer<typeof formatFileRequestSchema>

// ─── Theme colors (for swatch rendering) ──────────────────────────────────────

export const themeColorsSchema = z.object({
  accent: z.string().nullable().optional(),
  border: z.string().nullable().optional(),
  userMessageBg: z.string().nullable().optional(),
  toolSuccessBg: z.string().nullable().optional(),
  toolErrorBg: z.string().nullable().optional(),
  syntaxKeyword: z.string().nullable().optional(),
  syntaxString: z.string().nullable().optional(),
  mdHeading: z.string().nullable().optional(),
})
export type ThemeColors = z.infer<typeof themeColorsSchema>

// Full resolved theme tokens (vars palette + semantic colors) — for applying to OpenPi UI
export const themeTokensSchema = z.object({
  /** Raw palette vars resolved to hex, e.g. { crust: '#11111b', base: '#1e1e2e', ... } */
  vars: z.record(z.string()),
  /** Semantic color keys resolved to hex, e.g. { accent: '#cba6f7', success: '#a6e3a1', ... } */
  colors: z.record(z.string()),
})
export type ThemeTokens = z.infer<typeof themeTokensSchema>

// ─── Prompt templates (slash command completions) ──────────────────────────

export const promptTemplateSchema = z.object({
  /** Filename stem used as the slash command — e.g. 'review' → /review */
  name: z.string(),
  description: z.string(),
  /** Optional argument hint from frontmatter, e.g. "[file or path]" */
  argHint: z.string().optional(),
})
export type PromptTemplate = z.infer<typeof promptTemplateSchema>

export const slashCommandSourceSchema = z.enum(['builtin', 'extension', 'prompt', 'skill'])
export type SlashCommandSource = z.infer<typeof slashCommandSourceSchema>

export const slashCommandItemSchema = z.object({
  name: z.string(),
  description: z.string(),
  argHint: z.string().optional(),
  source: slashCommandSourceSchema,
})
export type SlashCommandItem = z.infer<typeof slashCommandItemSchema>

// ─── fff file search ────────────────────────────────────────────────────

export const fffFileSearchRequestSchema = z.object({
  query: z.string(),
  pageSize: z.number().int().positive().max(1000).optional(),
  cwd: z.string().min(1),
})
export type FffFileSearchRequest = z.infer<typeof fffFileSearchRequestSchema>

export const fffFileResultSchema = z.object({
  relativePath: z.string(),
  fileName: z.string(),
  dir: z.string(),
})
export type FffFileResult = z.infer<typeof fffFileResultSchema>

// ─── fff grep ───────────────────────────────────────────────────────────

export const fffGrepRequestSchema = z.object({
  query: z.string(),
  mode: z.enum(['plain', 'regex', 'fuzzy']).optional(),
  smartCase: z.boolean().optional(),
  maxMatchesPerFile: z.number().int().positive().max(50).optional(),
  timeBudgetMs: z.number().int().positive().max(10_000).optional(),
  cwd: z.string().min(1),
})
export type FffGrepRequest = z.infer<typeof fffGrepRequestSchema>

// ─── Pi settings ───────────────────────────────────────────────────────────

export const piSettingsSchema = z.record(z.string(), z.unknown())
export type PiSettings = z.infer<typeof piSettingsSchema>

export const settingsResultSchema = z.object({
  global: piSettingsSchema,
  project: piSettingsSchema,
  effective: piSettingsSchema,
  globalPath: z.string(),
  projectPath: z.string().nullable(),
})
export type SettingsResult = z.infer<typeof settingsResultSchema>

export const saveSettingsSchema = z.object({
  scope: z.enum(['global', 'project']),
  settings: piSettingsSchema,
})
export type SaveSettingsRequest = z.infer<typeof saveSettingsSchema>

// ─── Archive sessions ──────────────────────────────────────────────────────

// ─── Archived sessions ─────────────────────────────────────────────

export const archivedSessionItemSchema = z.object({
  archivedPath: z.string(),
  originalPath: z.string(),
  workspaceName: z.string(),
  /** File mtime in ms */
  archivedAt: z.number(),
})
export type ArchivedSessionItem = z.infer<typeof archivedSessionItemSchema>

// ─── Skills ─────────────────────────────────────────────────────────

export const skillItemSchema = z.object({
  /** Skill directory name (matches SKILL.md 'name' frontmatter) */
  name: z.string(),
  description: z.string(),
  /** Absolute path to the skill directory */
  path: z.string(),
  scope: z.enum(['user', 'project']),
  tags: z.array(z.string()),
})
export type SkillItem = z.infer<typeof skillItemSchema>

export const readSkillFileRequestSchema = z.object({
  path: z.string().min(1),
})
export type ReadSkillFileRequest = z.infer<typeof readSkillFileRequestSchema>

// ─── Directory listing ─────────────────────────────────────────────────────

export const listDirectoryRequestSchema = z.object({
  /** Path relative to workspace cwd */
  path: z.string().min(1),
})
export type ListDirectoryRequest = z.infer<typeof listDirectoryRequestSchema>

export const directoryEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  isDirectory: z.boolean(),
})
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>
export const listDirectoryResultSchema = z.array(directoryEntrySchema)
export type ListDirectoryResult = z.infer<typeof listDirectoryResultSchema>

export const unarchiveSessionsRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
})
export type UnarchiveSessionsRequest = z.infer<typeof unarchiveSessionsRequestSchema>

export const archiveSessionsRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
})
export type ArchiveSessionsRequest = z.infer<typeof archiveSessionsRequestSchema>

export const archiveSessionsResultSchema = z.object({
  archived: z.number(),
  skipped: z.number(),
})
export type ArchiveSessionsResult = z.infer<typeof archiveSessionsResultSchema>

export const deleteSessionsRequestSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
})
export type DeleteSessionsRequest = z.infer<typeof deleteSessionsRequestSchema>

export const deleteSessionRequestSchema = z.object({
  path: z.string().min(1),
})
export type DeleteSessionRequest = z.infer<typeof deleteSessionRequestSchema>

export const deleteSessionsResultSchema = z.object({
  deleted: z.number(),
  failed: z.number(),
})
export type DeleteSessionsResult = z.infer<typeof deleteSessionsResultSchema>

export const fffGrepMatchSchema = z.object({
  relativePath: z.string(),
  fileName: z.string(),
  lineNumber: z.number(),
  lineContent: z.string(),
  /** Inclusive [start, end] character indices within `lineContent`, for the renderer's highlighter */
  matchRanges: z.array(z.tuple([z.number(), z.number()])),
})
export type FffGrepMatch = z.infer<typeof fffGrepMatchSchema>

// ─── App self-update ─────────────────────────────────────────────────────────

export const appUpdateStatusSchema = z.object({
  state: z.enum(['idle', 'checking', 'available', 'up-to-date', 'error']),
  currentVersion: z.string(),
  latestVersion: z.string().nullable(),
  releaseUrl: z.string().nullable(),
  checkedAt: z.string().nullable(),
  error: z.string().nullable(),
})
export type AppUpdateStatus = z.infer<typeof appUpdateStatusSchema>

// ─── Pi-task agent catalog ─────────────────────────────────────────────────

/** One effective `task` delegate as pi-task's own discovery resolves it
 * (bundled < user < project precedence, hidden agents excluded). */
export const taskAgentInfoSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  source: z.enum(['bundled', 'user', 'project']),
  readonly: z.boolean(),
  proactive: z.boolean(),
  model: z.string().nullable(),
  thinking: z.string().nullable(),
  maxTurns: z.number().int().nullable(),
  runtime: z.string().nullable(),
  /** Explicit allowlist from `tools:` frontmatter; empty = default toolset. */
  tools: z.array(z.string()),
  disallowedTools: z.array(z.string()),
  skills: z.array(z.string()),
  path: z.string(),
})
export type TaskAgentInfo = z.infer<typeof taskAgentInfoSchema>

// ─── Session export bundle ───────────────────────────────────────────────────

export const exportedFileSchema = z.object({
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string(),
})
export type ExportedFile = z.infer<typeof exportedFileSchema>

export const exportSessionBundleResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('cancelled') }),
  z.object({
    status: z.literal('exported'),
    outDir: z.string(),
    sessionId: z.string(),
    files: z.array(exportedFileSchema),
    subSessionTaskIds: z.array(z.string()),
    warnings: z.array(z.string()),
  }),
  z.object({ status: z.literal('error'), message: z.string() }),
])
export type ExportSessionBundleResult = z.infer<typeof exportSessionBundleResultSchema>
