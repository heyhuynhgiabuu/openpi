import type { AwaitingPrompt } from '../../hooks/useOpenPiSession'
import type { CoreSlashCommand } from '../../lib/coreCommands'
import type { AttachedImage } from '../../lib/attachedImages'
import type { FileLineComment } from '../../lib/fileLineComments'
import type {
  ConversationPermissionState,
  ModelInfo,
  OpenPiOrchestratorView,
  OpenPiQueuedItem,
  PermissionMode,
  SessionStats,
  SetOrchestrator,
  SkillItem,
} from '../../lib/ipc'
import type { RunUsage } from '../../lib/runUsage'

export type QueueMode = 'prompt' | 'steer' | 'followup'

export interface SlashCommand {
  name: string
  description: string
  argHint?: string
}

export interface ComposerProps {
  input: string
  isStreaming: boolean
  isShellRunning: boolean
  awaitingPrompt?: AwaitingPrompt | null
  queueMode: QueueMode
  workspaceName: string
  /** Most-recent-first list of user message texts for Up/Down history navigation */
  promptHistory: string[]
  steeringQueue: string[]
  followUpQueue: string[]
  queuedItems?: OpenPiQueuedItem[]
  onWithdrawQueued?: (item: OpenPiQueuedItem) => Promise<unknown>
  onDeleteQueued?: (item: OpenPiQueuedItem) => Promise<unknown>
  setTextareaRef: (el: HTMLTextAreaElement) => void
  /** Workspace root path — used to fetch the file list for the context picker */
  cwd: string | null
  /** Active durable conversation ID for per-conversation file uploads (Web mode). */
  conversationId?: number | null
  /** Relative paths of files currently attached as context */
  attachedFiles: string[]
  onAddFile: (relPath: string) => void
  onRemoveFile: (relPath: string) => void
  /** File line comments captured from the file preview modal */
  lineComments: FileLineComment[]
  onRemoveLineComment: (id: string) => void
  /** Pasted/dropped image attachments */
  attachedImages: AttachedImage[]
  imageError: string | null
  onAddImageFiles: (files: readonly File[]) => Promise<void>
  onRemoveImage: (id: string) => void
  onClearImageError: () => void
  /** Loaded skill items (prepended as context on send) */
  loadedSkills: SkillItem[]
  onAddSkill: (skill: SkillItem) => void
  onRemoveSkill: (name: string) => void
  // Model
  models: ModelInfo[]
  currentModel: ModelInfo | null
  onSelectModel: (model: ModelInfo, thinkingLevel?: string) => void
  orchestrator?: OpenPiOrchestratorView | null
  onSetOrchestrator?: (payload: SetOrchestrator) => void
  // Thinking
  thinkingLevel: string
  onThinkingLevel: (level: string) => void
  // Provider actions
  onConnectProvider: () => void
  onManageModels: () => void
  onInput: (value: string) => void
  onQueueMode: (mode: QueueMode | ((mode: QueueMode) => QueueMode)) => void
  onSend: () => void
  onShellSend: () => void
  onAbort: () => void
  /** 0-100 percentage of context window consumed. Null when unknown. */
  contextPercent?: number | null
  /** Full session stats for the context popover. */
  sessionStats?: SessionStats | null
  /** Last completed agent run tokens-per-second, Pi-compatible wall-clock TPS. */
  agentTps?: number | null
  /** Live token/cost totals for the current agent run (updated per turn). */
  runUsage?: RunUsage
  /** Available subagent types for @mention autocomplete. */
  availableAgentTypes?: { name: string; description: string }[]
  /** OpenPi core slash commands (intercepted before Pi session dispatch). */
  coreCommands?: () => CoreSlashCommand[]
  /** Per-conversation permission mode state & setter (Strict / Scoped / YOLO). */
  permissionState?: ConversationPermissionState
  onSelectPermissionMode?: (mode: PermissionMode) => void
}
