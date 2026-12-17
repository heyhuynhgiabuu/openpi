import { z } from 'zod'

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

export const mcpExposureSchema = z.enum(['codemode', 'deferred', 'direct', 'hidden'])
export type McpExposure = z.infer<typeof mcpExposureSchema>

export const mcpOAuthStatusSchema = z.enum([
  'signed_in',
  'sign_in_required',
  'signing_in',
  'signed_out',
])
export type McpOAuthStatus = z.infer<typeof mcpOAuthStatusSchema>

export const mcpServerStatusSchema = z.object({
  name: z.string(),
  scope: z.enum(['global', 'project']),
  transport: z.enum(['stdio', 'http', 'unknown']),
  exposure: mcpExposureSchema,
  enabled: z.boolean(),
  blockedByTrust: z.boolean(),
  command: z.string().optional(),
  origin: z.string().optional(),
  oauthStatus: mcpOAuthStatusSchema.optional(),
})
export type McpServerStatus = z.infer<typeof mcpServerStatusSchema>

export const builtinToolStatusSchema = z.object({
  id: z.enum(['mcp', 'codemode', 'tool-search']),
  enabled: z.boolean(),
  activeByDefault: z.boolean(),
  note: z.string(),
})
export type BuiltinToolStatus = z.infer<typeof builtinToolStatusSchema>

export const mcpBuiltinStatusSchema = z.object({
  builtins: z.array(builtinToolStatusSchema),
  servers: z.array(mcpServerStatusSchema),
  errors: z.array(z.string()),
})
export type McpBuiltinStatus = z.infer<typeof mcpBuiltinStatusSchema>

export const projectTrustConfigItemSchema = z.object({
  kind: z.enum(['mcp', 'settings', 'agents', 'extensions']),
  label: z.string(),
})
export type ProjectTrustConfigItem = z.infer<typeof projectTrustConfigItemSchema>

export const customizationsInventorySchema = z.object({
  cwd: z.string().nullable(),
  workspaceTrusted: z.boolean(),
  projectTrustItems: z.array(projectTrustConfigItemSchema).optional(),
  runtime: z.enum(['sdk', 'durable']).optional(),
  mcpStatus: mcpBuiltinStatusSchema.optional(),
  items: z.array(customizationItemSchema),
  diagnostics: z.array(customizationDiagnosticSchema),
})
export type CustomizationsInventory = z.infer<typeof customizationsInventorySchema>

const mcpSaveBaseFields = {
  name: z.string().trim().min(1).max(120),
  exposure: mcpExposureSchema.optional(),
  enabled: z.boolean().optional(),
  timeout: z.number().int().min(1).max(600).optional(),
}

export const mcpSaveServerRequestSchema = z.discriminatedUnion('transport', [
  z.object({
    ...mcpSaveBaseFields,
    transport: z.literal('stdio'),
    command: z.string().trim().min(1).max(2_000),
    args: z.array(z.string().max(4_000)).max(200).optional(),
    env: z.record(z.string().min(1).max(200), z.string().max(16_000)).optional(),
    cwd: z.string().max(2_000).optional(),
  }),
  z.object({
    ...mcpSaveBaseFields,
    transport: z.literal('http'),
    url: z.string().trim().min(1).max(4_000),
    headers: z.record(z.string().min(1).max(200), z.string().max(16_000)).optional(),
  }),
])
export type McpSaveServerRequest = z.infer<typeof mcpSaveServerRequestSchema>

export const mcpUpdateServerRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().optional(),
  exposure: mcpExposureSchema.optional(),
})
export type McpUpdateServerRequest = z.infer<typeof mcpUpdateServerRequestSchema>

export const mcpRemoveServerRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
})
export type McpRemoveServerRequest = z.infer<typeof mcpRemoveServerRequestSchema>

export const mcpOAuthServerRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
})
export type McpOAuthServerRequest = z.infer<typeof mcpOAuthServerRequestSchema>

export const mcpMutationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    cancelled: z.boolean().optional(),
    error: z.string().optional(),
  }),
])
export type McpMutationResult = z.infer<typeof mcpMutationResultSchema>

// ─── Theme colors & resolved tokens ─────────────────────────────────────────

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

// ─── OpenPi durable subagent presets ───────────────────────────────────────

export const subagentPresetModelSpecSchema = z.object({
  model: z.string().min(1),
  thinking: z.string().optional(),
})
export type SubagentPresetModelSpec = z.infer<typeof subagentPresetModelSpecSchema>

export const subagentPresetInfoSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  scope: z.enum(['global', 'project']),
  readonly: z.boolean(),
  hidden: z.boolean(),
  proactive: z.boolean(),
  frontmatterModels: z.array(subagentPresetModelSpecSchema),
  thinking: z.string().nullable(),
})
export type SubagentPresetInfo = z.infer<typeof subagentPresetInfoSchema>
