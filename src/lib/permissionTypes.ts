import { z } from 'zod'

/**
 * Permission mode & rule contracts shared across renderer, preload, and Electron main.
 * See docs/decisions/2026-12-15-permission-modes.md (Option A: Strict / Scoped / YOLO).
 */

export const permissionModeSchema = z.enum(['strict', 'scoped', 'yolo'])
export type PermissionMode = z.infer<typeof permissionModeSchema>

export const permissionScopeSchema = z.enum(['local', 'remote'])
export type PermissionScope = z.infer<typeof permissionScopeSchema>

export const permissionRuleCategorySchema = z.enum([
  'file_read',
  'file_write',
  'mcp_tool',
  'browser_url',
  'network_host',
])
export type PermissionRuleCategory = z.infer<typeof permissionRuleCategorySchema>

export const permissionRuleActionSchema = z.enum(['allow', 'ask', 'deny'])
export type PermissionRuleAction = z.infer<typeof permissionRuleActionSchema>

export const permissionRuleSchema = z.object({
  id: z.string().min(1),
  scope: permissionScopeSchema,
  category: permissionRuleCategorySchema,
  action: permissionRuleActionSchema,
  pattern: z.string().min(1),
  createdAt: z.string().min(1),
})
export type PermissionRule = z.infer<typeof permissionRuleSchema>

export const addPermissionRuleInputSchema = z.object({
  scope: permissionScopeSchema,
  category: permissionRuleCategorySchema,
  action: permissionRuleActionSchema,
  pattern: z.string().trim().min(1),
})
export type AddPermissionRuleInput = z.infer<typeof addPermissionRuleInputSchema>

export const sandboxStatusSchema = z.object({
  active: z.boolean(),
  backend: z.enum(['macos-seatbelt', 'linux-bwrap', 'gondolin-krun', 'gondolin-qemu', 'none']),
  scope: z.enum(['filesystem', 'filesystem-network', 'microvm', 'none']),
  reason: z.string().optional(),
})
export type SandboxStatus = z.infer<typeof sandboxStatusSchema>

export const permissionSettingsSnapshotSchema = z.object({
  localMode: permissionModeSchema,
  remoteMode: permissionModeSchema,
  rules: z.array(permissionRuleSchema),
  sandbox: sandboxStatusSchema.optional(),
})
export type PermissionSettingsSnapshot = z.infer<typeof permissionSettingsSnapshotSchema>

export const conversationPermissionStateSchema = z.object({
  conversationId: z.number().int().positive().nullable(),
  scope: permissionScopeSchema,
  effectiveMode: permissionModeSchema,
  overrideMode: permissionModeSchema.nullable(),
  defaultMode: permissionModeSchema,
  sandbox: sandboxStatusSchema.optional(),
})
export type ConversationPermissionState = z.infer<typeof conversationPermissionStateSchema>

export const DEFAULT_PERMISSION_MODE: PermissionMode = 'scoped'

export const PERMISSION_MODE_PREF_KEYS = {
  local: 'policy.mode.local',
  remote: 'policy.mode.remote',
} as const

export interface PermissionModeMeta {
  readonly mode: PermissionMode
  readonly label: string
  readonly description: string
}

export const PERMISSION_MODE_LIST: readonly PermissionModeMeta[] = [
  {
    mode: 'strict',
    label: 'Strict',
    description: 'Ask before commands, file edits, MCP, and external URLs.',
  },
  {
    mode: 'scoped',
    label: 'Scoped',
    description: 'Run freely in workspace; ask outside, for MCP, or external URLs.',
  },
  {
    mode: 'yolo',
    label: 'YOLO',
    description: 'Skip confirmation prompts; hard secret & .git locks stay on.',
  },
] as const

export const PERMISSION_MODE_META: Readonly<Record<PermissionMode, PermissionModeMeta>> = {
  strict: PERMISSION_MODE_LIST[0],
  scoped: PERMISSION_MODE_LIST[1],
  yolo: PERMISSION_MODE_LIST[2],
}

export function parsePermissionMode(raw: string | null | undefined): PermissionMode {
  const parsed = permissionModeSchema.safeParse(raw)
  return parsed.success ? parsed.data : DEFAULT_PERMISSION_MODE
}
