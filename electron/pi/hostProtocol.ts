import type { ExtensionUiRequest } from '../../src/lib/extensionUiTypes'
import type {
  NavigateSessionTreeResult,
  OrchestratorModelInput,
  PromptImage,
  ProviderLoginEvent,
} from '../../src/lib/ipc'

/**
 * Shared command & event protocol types between Electron IPC / RemoteHost
 * and `DurableMainHost`. Pure TypeScript types — zero Electron or SDK imports.
 */

export type SidecarCommand =
  | {
      type: 'start_session'
      cwd: string
      sessionFile?: string
      forkEntryId?: string
      requestId?: string
      workspaceTrusted?: boolean
    }
  | {
      type: 'prompt'
      text: string
      contextPrefix?: string
      images?: PromptImage[]
      requestId?: string
    }
  | {
      type: 'steer'
      text: string
      contextPrefix?: string
      images?: PromptImage[]
      requestId?: string
    }
  | {
      type: 'follow_up'
      text: string
      contextPrefix?: string
      images?: PromptImage[]
      requestId?: string
    }
  | { type: 'list_prompt_templates'; requestId: string; cwd?: string; workspaceTrusted?: boolean }
  | { type: 'list_slash_commands'; requestId: string; cwd?: string; workspaceTrusted?: boolean }
  | { type: 'list_skills'; requestId: string; cwd?: string; workspaceTrusted?: boolean }
  | {
      type: 'read_skill_file'
      requestId: string
      path: string
      cwd?: string
      workspaceTrusted?: boolean
    }
  | { type: 'abort' }
  | { type: 'set_model'; provider: string; modelId: string; thinkingLevel?: string }
  | { type: 'set_thinking'; level: string }
  | {
      type: 'set_orchestrator'
      requestId?: string
      enabled: boolean
      planner?: OrchestratorModelInput
      executor?: OrchestratorModelInput
      reviewCadence?: number
    }
  | { type: 'get_stats'; requestId: string }
  | { type: 'get_models'; requestId: string }
  | { type: 'execute_bash'; requestId: string; command: string; excludeFromContext?: boolean }
  | { type: 'set_session_name'; name: string }
  | { type: 'fork_session'; entryId?: string; workspaceTrusted: boolean; requestId?: string }
  | { type: 'navigate_tree'; entryId: string; requestId: string }
  | { type: 'compact'; customInstructions?: string; requestId: string }
  | { type: 'reload_session'; requestId: string }
  | { type: 'get_session_info'; requestId: string }
  | { type: 'copy_last_assistant_text'; requestId: string }
  | { type: 'get_settings'; requestId: string }
  | { type: 'save_settings'; scope: 'global' | 'project'; settings: Record<string, unknown> }
  | { type: 'get_default_project_trust'; requestId: string }
  | { type: 'set_default_project_trust'; defaultProjectTrust: 'ask' | 'always' | 'never' }
  | { type: 'get_providers'; requestId: string }
  | { type: 'set_provider_key'; requestId: string; provider: string; apiKey: string }
  | { type: 'remove_provider_key'; requestId: string; provider: string }
  | { type: 'invalidate_models' }
  | { type: 'login_provider'; requestId: string; providerId: string }
  | { type: 'logout_provider'; requestId: string; providerId: string }
  | { type: 'resolve_provider_prompt'; providerId: string; value: string }
  | {
      type: 'extension_ui_response'
      id: string
      cancelled?: boolean
      confirmed?: boolean
      value?: string
      approved?: number[]
      remember?: boolean
    }
  | { type: 'stop' }

export type SidecarMessage =
  | { type: 'ready' }
  | { type: 'session_ready'; requestId?: string; payload: SessionReadyPayload }
  | { type: 'session_event'; event: Record<string, unknown> }
  | { type: 'session_error'; requestId?: string; message: string; code?: string }
  | { type: 'session_index_updated' }
  | { type: 'stats_result'; requestId: string; stats: Record<string, unknown> }
  | { type: 'models_result'; requestId: string; models: unknown[] }
  | { type: 'bash_result'; requestId: string; result: unknown }
  | { type: 'compact_result'; requestId: string }
  | { type: 'navigate_tree_result'; requestId: string; result: NavigateSessionTreeResult }
  | { type: 'session_info_result'; requestId: string; info: SessionInfoPayload }
  | { type: 'last_assistant_text_result'; requestId: string; text: string | null }
  | { type: 'settings_result'; requestId: string; result: unknown }
  | { type: 'providers_result'; requestId: string; providers: unknown[] }
  | { type: 'provider_mutation_result'; requestId: string }
  | {
      type: 'default_project_trust_result'
      requestId: string
      defaultProjectTrust: 'ask' | 'always' | 'never'
    }
  | { type: 'prompt_templates_result'; requestId: string; prompts: unknown[] }
  | { type: 'slash_commands_result'; requestId: string; commands: unknown[] }
  | { type: 'skills_result'; requestId: string; skills: unknown[] }
  | { type: 'skill_file_result'; requestId: string; content: string | null }
  | { type: 'provider_login_event'; requestId: string; event: ProviderLoginEvent }
  | { type: 'output_append'; line: { level: string; text: string; ts: number } }
  | { type: 'extension_ui_request'; request: ExtensionUiRequest }
  | { type: 'error'; requestId?: string; message: string }
  | { type: 'stopped' }

export type SessionReadyPayload = {
  cwd: string
  sessionFile: string | null
  sessionId: string | null
  sessionName: string | null
  model: {
    id: string
    name: string
    provider: string
    reasoning: boolean
    contextWindow: number
  } | null
  thinkingLevel: string | null
  runtime?: 'sdk' | 'durable'
  isSubSession?: boolean
  rootCwd?: string | null
  worktreeBranch?: string | null
  parentSessionPath?: string | null
  parentSessionTitle?: string | null
  parentSessionAvailable?: boolean
  parentSessionArchived?: boolean
  notice?: string | null
}

export type SessionInfoPayload = {
  sessionFile: string | null
  sessionId: string | null
  sessionName: string | null
  model: {
    id: string
    name: string
    provider: string
    reasoning: boolean
    contextWindow: number
  } | null
  thinkingLevel: string | null
  messageCount: number
  contextUsagePercent: number | null
  contextTokens: number | null
  contextWindow: number | null
}
