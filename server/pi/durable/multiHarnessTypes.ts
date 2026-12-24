import type { ModelThinkingLevel, Models } from '@earendil-works/pi-ai'
import type { Report, Storage, UserInput } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import type { SshConnectOptions } from '@earendil-works/pi-env'
import type {
  OpenRemoteTerminalOptions,
  RemotePlatform,
  RemoteTerminalSession,
} from './remoteEnvManager'
export type { OpenRemoteTerminalOptions, RemoteTerminalSession }
import type { ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import type { ConversationPermissionState, PermissionMode } from '../../../src/lib/permissionTypes'
import type { ArtifactStore } from '../../services/artifactStore'
import type { EgressProxyHandle } from '../../services/egressProxy'
import type { PermissionStore } from '../../services/permissionStore'
import type {
  AbortSubmissionResult,
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  CustomizationDiagnostic,
  OpenPiConversationView,
  SendSubagentMessageResult,
  SessionTrajectoryResponse,
  SessionTreeResponse,
  StopSubagentResult,
} from '../../../src/lib/ipc'
import type { BashResult } from './bash'
import type { SshTarget } from './executionEnv'
import type { DurableMcpOAuthHooks } from './mcpTransport'
import type { SessionSearchToolDeps } from './sessionSearch'
import type {
  CreateConversationInput,
  DurableCompaction,
  DurableModelRef,
  DurableNavigation,
  DurablePolicyWiring,
  DurableQueued,
  DurableReviewWiring,
  DurableSubmitResult,
  ImportJsonlConversationInput,
  ImportJsonlConversationResult,
  ManagedConversationState,
  OpenConversationInput,
  WebToolsWiring,
} from './types'
export type {
  CreateConversationInput,
  ImportJsonlConversationInput,
  ImportJsonlConversationResult,
  ManagedConversationState,
  OpenConversationInput,
}
import type { PendingUiGateSummary } from './uiGate'
export type { PendingUiGateSummary }
import type {
  AppliedOrchestratorResult,
  SetOrchestratorHarnessInput,
} from './orchestratorHarnessOps'
import type { QueuedTextInput } from './queued'
import type { SessionFileHeader, SessionFileResult } from './sessionFile'
import type { DurableStats } from './stats'
import type { ConversationViewMeta } from './viewProjector'

/**
 * Contract for the single multi-conversation Durable Harness hosted in Electron Main (Stage 3.3).
 * Pure TypeScript + `@earendil-works/pi-durable` — zero `electron` or legacy SDK imports.
 */

export interface MultiDurableHarnessOptions {
  /** Caller-owned storage, models, and agent dir. */
  storage: Storage
  models: Models
  userAgentDir?: string
  /** Dynamic workspace trust predicate (queried per conversation cwd). */
  isWorkspaceTrusted?: (cwd: string) => boolean
  /** Install coding tools (read/write/edit/bash). Defaults to true. */
  tools?: boolean
  /** Install QuickJS codemode extension. Defaults to `tools !== false`. */
  codemode?: boolean
  /** Install native `openpi.subagents` extension. Defaults to `tools !== false`. */
  subagents?: boolean
  /** Install desktop policy `beforeTool` gate. Defaults to true. */
  policy?: boolean | DurablePolicyWiring
  /** Install pre-apply review `beforeTool` gate. */
  review?: DurableReviewWiring
  webTools?: WebToolsWiring
  /** Compaction overrides. */
  compaction?: { keepRecentTokens?: number }
  /** Optional SSH remote target for `@earendil-works/pi-env`. */
  remote?: SshTarget
  /** Dynamic SSH target resolver for per-conversation remote workspaces (Phase 9.1). */
  resolveSshTarget?: (targetId: string) => Promise<SshConnectOptions | null>
  /** Packaged daemon resolver (extracts `.gz` remote daemons in packaged macOS builds). */
  resolveRemoteBinary?: (
    remote: Pick<RemotePlatform, 'platform' | 'arch'>,
    defaultPackagedPath: string
  ) => string
  /** Optional DI seam for deterministic tests without spawning real SSH processes. */
  createRemoteEnv?: (targetId: string, remoteCwd: string) => Promise<ExecutionEnv>
  /** Optional DI seam for deterministic remote terminal tests without spawning real SSH. */
  openRemoteTerminal?: (
    targetId: string,
    options: OpenRemoteTerminalOptions
  ) => Promise<RemoteTerminalSession>
  /** Enable local `pi-env` Rust daemon (default true). */
  useLocalDaemon?: boolean
  /** OS filesystem sandbox mode for local agent shell commands (default `'auto'`; `'off'` is test-only). */
  sandbox?: 'auto' | 'off'
  /** Optional Phase 2C local HTTP/CONNECT egress proxy handle. */
  egressProxy?: EgressProxyHandle
  /** Report callback for faulted/interrupted durable tasks. */
  onReport?: (report: Report) => void
  /** Called when a durable `beforeTool` gate parks (or rehydrates on restart). */
  onUiGateOpened?: (gate: PendingUiGateSummary) => void
  /** Called when a durable `beforeTool` gate is resolved via signal. */
  onUiGateClosed?: (gate: PendingUiGateSummary) => void
  /** Initial local workspace path for loading trusted project MCP/codemode config. */
  initialWorkspacePath?: string | null
  /** Main-process permission store (global defaults + rule table). */
  permissionStore?: PermissionStore
  /** Optional provider of archived/deleted conversation IDs to pre-abort before rehydrating gates. */
  listInactiveConversationIds?: () => Promise<number[]> | number[]
  /** Optional store backing the `coca.artifact` durable extension. */
  artifactStore?: ArtifactStore
  /** Optional desktop-owned OAuth hooks for HTTP MCP servers. */
  mcpOAuth?: DurableMcpOAuthHooks
  /** Optional `coca.search` SQLite FTS5 session recall wiring. */
  sessionSearch?: SessionSearchToolDeps
}

export interface MultiDurableHarness {
  createConversation(input: CreateConversationInput): Promise<ManagedConversationState>
  openConversation(input: OpenConversationInput): Promise<ManagedConversationState>
  importJsonlConversation(
    input: ImportJsonlConversationInput
  ): Promise<ImportJsonlConversationResult>
  hasConversation(conversationId: number): boolean
  listOpenConversationIds(): number[]

  prompt(id: number, content: UserInput, requestId?: string): Promise<DurableSubmitResult>
  submitPrompt(
    id: number,
    content: UserInput,
    requestId?: string
  ): Promise<{ settled: Promise<DurableSubmitResult> }>
  queue(
    conversationId: number,
    content: UserInput,
    mode: 'steer' | 'followUp',
    displayText?: QueuedTextInput,
    requestId?: string
  ): Promise<DurableQueued>
  abortSubmission(conversationId: number, submissionId: number): Promise<AbortSubmissionResult>
  /** Shared pi-images processor; undefined when unavailable. */
  getImageProcessor(): Promise<ImageProcessor | undefined>
  abort(conversationId: number, options?: { background?: boolean }): Promise<void>
  configure(
    conversationId: number,
    change: { model?: DurableModelRef; thinkingLevel?: ModelThinkingLevel }
  ): Promise<void>
  setOrchestrator(
    conversationId: number,
    input: SetOrchestratorHarnessInput
  ): Promise<AppliedOrchestratorResult>
  disableOrchestratorAndConfigure(
    conversationId: number,
    change: { model?: DurableModelRef; thinkingLevel?: ModelThinkingLevel }
  ): Promise<void>
  setThinkingWithOrchestrator(
    conversationId: number,
    level: ModelThinkingLevel
  ): Promise<ModelThinkingLevel>
  compact(conversationId: number, instructions?: string): Promise<DurableCompaction>
  executeBash(
    conversationId: number,
    command: string,
    options?: { excludeFromContext?: boolean }
  ): Promise<BashResult>
  setSessionName(conversationId: number, name: string): Promise<void>
  agentState(
    conversationId: number
  ): Promise<{ model?: DurableModelRef; thinkingLevel: ModelThinkingLevel }>
  stats(conversationId: number): Promise<DurableStats>

  fork(
    conversationId: number,
    lineId: string | undefined,
    header: SessionFileHeader
  ): Promise<number>
  navigate(
    conversationId: number,
    lineId: string,
    header: SessionFileHeader
  ): Promise<{ result: DurableNavigation; activeConversationId: number }>
  exportSession(
    conversationId: number,
    targetPath: string,
    header: SessionFileHeader
  ): Promise<SessionFileResult>
  getSessionTree(
    conversationId: number,
    sessionPath: string,
    header: SessionFileHeader,
    leafId?: string
  ): Promise<SessionTreeResponse>
  getSessionTrajectory(
    conversationId: number,
    sessionPath: string,
    header: SessionFileHeader,
    leafId?: string
  ): Promise<SessionTrajectoryResponse>

  renderInput(conversationId: number, text: string): Promise<string>
  promptCommands(
    cwd?: string
  ): Promise<Array<{ name: string; description: string; argHint?: string }>>
  diagnostics(): readonly CustomizationDiagnostic[]

  getConversationSnapshot(
    conversationId: number,
    meta: ConversationViewMeta,
    limit?: number
  ): Promise<OpenPiConversationView>
  loadOlderEntries(
    conversationId: number,
    beforeEntryId: number,
    limit?: number
  ): Promise<ConversationViewLoadOlderResult>
  subscribeView(
    conversationId: number,
    getMeta: () => ConversationViewMeta,
    listener: (patch: ConversationViewPatch) => void,
    options?: { flushMs?: number }
  ): Promise<() => Promise<void>>
  subscribeEvents(
    conversationId: number,
    onEvent: (event: Record<string, unknown>) => void
  ): Promise<() => Promise<void>>

  /** Watch run settle for any conversation in the store (including untracked subagents). */
  watchRunSettled(conversationId: number, onSettled: () => void): Promise<() => Promise<void>>

  clearCaches(): void
  getRemoteExecutionEnv(targetId: string, remoteCwd: string): Promise<ExecutionEnv>
  openRemoteTerminal(
    targetId: string,
    options: OpenRemoteTerminalOptions
  ): Promise<RemoteTerminalSession>
  evictRemoteTarget(targetId: string): void
  resolveSubagentOwnership(
    conversationId: number
  ): Promise<{ rootConversationId: number; ownerTaskId: number } | null>
  stopSubagent(
    parentConversationId: number,
    selector: { name?: string; childConversationId?: number }
  ): Promise<StopSubagentResult>
  sendSubagentMessage(
    parentConversationId: number,
    childConversationId: number,
    message: string,
    mode: 'steer' | 'followUp'
  ): Promise<SendSubagentMessageResult>
  /** Deliver a UI approval/denial signal to a durable parked `beforeTool` gate. */
  resolveUiGate(response: ExtensionUiResponse): Promise<boolean>
  /** List currently persisted live sleeping UI gates. */
  listPendingUiGates(): Promise<PendingUiGateSummary[]>
  /** Rehydrate surviving parked UI gates after restart and re-emit them to UI/Remote. */
  rehydratePendingUiGates(): Promise<PendingUiGateSummary[]>
  /** Re-emit every live sleeping gate (used on renderer reload & RemoteHost enable). */
  replayPendingUiGates(): Promise<PendingUiGateSummary[]>
  /** Read-only trajectory projection without opening/tracking or calling `harness.resume()`. */
  readSessionTrajectory(
    conversationId: number,
    sessionPath: string,
    header: SessionFileHeader,
    branchConversationIds?: readonly number[],
    leafId?: string
  ): Promise<SessionTrajectoryResponse>
  /** Fuzzy file search over the shared `pi-env` local or remote execution env. */
  searchWorkspaceFiles(
    cwd: string,
    query: string,
    pageSize?: number
  ): Promise<Array<{ relativePath: string; fileName: string; dir: string }> | null>
  /** Reconcile workspace trust state (MCP, codemode, customizations cache) for `workspacePath`. */
  syncWorkspaceTrust(workspacePath: string): Promise<void>
  /** Reload global MCP servers and reconcile open conversations. */
  reloadMcp(options?: { forceWorkspaces?: boolean }): Promise<void>
  reloadWebTools(): Promise<void>
  /** Read effective/override/default permission mode for a conversation. */
  getConversationPermission(conversationId: number): Promise<ConversationPermissionState>
  /** Set (or clear with `null`) per-conversation permission mode override. */
  setConversationPermissionMode(
    conversationId: number,
    mode: PermissionMode | null
  ): Promise<ConversationPermissionState>
  /** Clear turn-scoped pre-apply review skip flag when a run settles or aborts. */
  clearTurnSkipPreApply(conversationId: number): Promise<void>
  waitIdle(): Promise<void>
  close(): Promise<void>
}
