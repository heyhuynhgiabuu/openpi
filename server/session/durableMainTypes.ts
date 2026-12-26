import type { ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import type { SandboxStatus } from '../../src/lib/permissionTypes'
import type {
  AbortSubmissionResult,
  ConversationPermissionState,
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  ModelInfo,
  PermissionMode,
  PromptImage,
  ProviderLoginEvent,
  SendSubagentMessageResult,
  SessionHistoryPage,
  SessionReady,
  SessionTrajectoryResponse,
  SessionTreeResponse,
  SetOrchestrator,
  SlashCommandItem,
  StopSubagentResult,
} from '../../src/lib/ipc'
import type { GondolinVmPool } from '../pi/durable/gondolinPool'
import type {
  ExecutionEnv,
  OpenRemoteTerminalOptions,
  RemotePlatform,
  RemoteTerminalSession,
  SshConnectOptions,
} from '../pi/durable/remoteEnvManager'
import type { SidecarCommand, SidecarMessage } from '../pi/hostProtocol'
import type { ArtifactStore } from '../services/artifactStore'
import type { CredentialCipher } from '../services/credentials/credentialStore'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import type { EgressProxyHandle } from '../services/egressProxy'
import type { GondolinSecretStore } from '../services/gondolinSecretStore'
import type { McpOAuthManager } from '../services/mcpOAuthManager'
import type { PermissionStore } from '../services/permissionStore'
import type { UnifiedDatabase } from '../services/unifiedDb'
import type { WebSearchStore } from '../services/webSearchStore'
import type {
  CreateBackgroundConversationInput,
  CreatedBackgroundConversation,
  SetBackgroundModelInput,
  SetBackgroundModelResult,
} from './durableBackgroundOps'
import type { DurableMainProviders } from './durableMainProviders'
import type { NotificationCapture } from './notificationCapture'
import type { SessionSearchIndex } from './sessionSearchIndex'
import type { SessionIndexStore } from './sessionIndex'
import type { ActivityEntry } from './sessionActivity'

export interface DurableMainHostDeps {
  unifiedDb: UnifiedDatabase
  sessionIndex: SessionIndexStore
  credentialCipher: CredentialCipher
  permissionStore?: PermissionStore
  resolveConversationReadOnlyDirs?: (
    conversationId: number,
    rootConversationId?: number
  ) => readonly string[]
  sessionSearchIndex?: SessionSearchIndex
  isAuthorizedSessionSearchConversation?: (conversationId: number) => boolean | Promise<boolean>
  isWorkspaceRegistered?: (workspacePath: string) => boolean | Promise<boolean>
  artifactStore?: ArtifactStore
  egressProxy?: EgressProxyHandle
  gondolinSecretStore?: GondolinSecretStore
  gondolinPool?: GondolinVmPool
  getAgentDir: () => string
  emitSidecarMessage: (message: SidecarMessage) => void
  emitLoginEvent: (event: ProviderLoginEvent) => void
  onLoginSettled?: (providerId: string) => void
  openExternal?: (url: string) => Promise<void> | void
  showSystemNotification?: (
    key: 'notifyAgentStatus' | 'notifyErrors',
    title: string,
    body: string
  ) => void
  onActiveConversationChanged?: () => void
  /** Push one inbox activity entry to the renderer. */
  onActivityUpdate?: (entry: ActivityEntry) => void
  /** Persist one background terminal/attention event in the notifications inbox. */
  captureNotification?: (input: NotificationCapture) => Promise<void> | void
  /** The durable session index row changed (title, counts); the renderer reloads its list. */
  onSessionIndexChanged?: () => void
  resolveSshTarget?: (targetId: string) => Promise<SshConnectOptions | null>
  resolveRemoteBinary?: (
    remote: Pick<RemotePlatform, 'platform' | 'arch'>,
    defaultPackagedPath: string
  ) => string
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface StartDurableSessionOptions {
  sessionFile?: string
  workspacePath?: string
  initialModel?: { provider: string; modelId: string }
  initialThinkingLevel?: string
  initialOrchestrator?: SetOrchestrator
}

export interface DurableMainHost {
  readonly providers: DurableMainProviders
  readonly egressProxy: EgressProxyHandle
  warmup(): Promise<void>
  getModelsRuntime(): Promise<OpenPiModelsRuntime>
  resolveDefaultSession(
    cwd?: string
  ): Promise<{ model: ModelInfo | null; thinkingLevel: string | null }>
  getActiveModelInfo(): { provider: string; modelId: string } | null
  startSession(cwd: string, options?: StartDurableSessionOptions): Promise<SessionReady>
  sendCommand(cmd: SidecarCommand): boolean
  requestCommand<T extends SidecarMessage>(cmd: SidecarCommand & { requestId: string }): Promise<T>
  resolveExtensionUi(response: ExtensionUiResponse): boolean
  resolveExtensionUiAsync?(response: ExtensionUiResponse): Promise<boolean>
  /** Agent inbox: current per-conversation activity entries. */
  activitySnapshot(): ActivityEntry[]
  markAllActivityViewed(): void
  /** Drop one conversation's activity entry; resolves whether it had been opened this run. */
  removeActivity(conversationId: number): Promise<boolean>
  /** Best-effort re-admission after a lifecycle mutation fails and the conversation stays live. */
  restoreActivity(conversationId: number): Promise<void>
  /** Clear the removal mark once a lifecycle mutation settled; never blocks the mutation itself. */
  endRemoval(conversationId: number): void
  detachForeground(): Promise<void>
  abortConversation(conversationId: number): Promise<void>
  abortSubmission(conversationId: number, submissionId: number): Promise<AbortSubmissionResult>
  exportConversation(conversationId: number, targetPath: string): Promise<void>
  getSessionTree(conversationId: number, leafId?: string): Promise<SessionTreeResponse>
  getSessionTrajectory(conversationId: number, leafId?: string): Promise<SessionTrajectoryResponse>
  getSessionHistoryPage(
    conversationId: number,
    options?: { limit?: number; beforeEntryId?: string }
  ): Promise<SessionHistoryPage>
  subscribeActiveConversationView(
    listener: (patch: ConversationViewPatch) => void
  ): Promise<(() => Promise<void>) | null>
  subscribeConversationViewListener(
    conversationId: number,
    listener: (patch: ConversationViewPatch) => void
  ): Promise<(() => Promise<void>) | null>
  isConversationAuthorized(conversationId: number): Promise<boolean>
  submitConversationInput(
    conversationId: number,
    mode: 'prompt' | 'steer' | 'follow_up',
    text: string,
    requestId: string,
    images?: PromptImage[]
  ): Promise<{ ok: true }>
  subscribeConversationEventsListener(
    conversationId: number,
    listener: (event: Record<string, unknown>) => void
  ): Promise<(() => Promise<void>) | null>
  openConversationMeta(conversationId: number): Promise<SessionReady>
  setConversationThinking(
    conversationId: number,
    level: string
  ): Promise<{ ok: true; thinkingLevel: string }>
  setConversationOrchestrator(conversationId: number, input: SetOrchestrator): Promise<{ ok: true }>
  renameConversation(conversationId: number, name: string): Promise<{ ok: true }>
  compactConversation(conversationId: number, instructions?: string): Promise<{ ok: true }>
  getConversationStats(conversationId: number): Promise<Record<string, unknown>>
  forkConversation(conversationId: number, entryId?: string): Promise<SessionReady>
  navigateConversationTree(
    conversationId: number,
    entryId: string
  ): Promise<{
    cancelled: boolean
    leafId: string | null
    activeConversationId: number
    editorText?: string
  }>
  getConversationPermissionById(conversationId: number): Promise<ConversationPermissionState>
  setConversationPermissionModeById(
    conversationId: number,
    mode: PermissionMode | null
  ): Promise<ConversationPermissionState>
  listSlashCommands(cwd?: string): Promise<SlashCommandItem[]>
  createBackgroundConversation(
    input: CreateBackgroundConversationInput
  ): Promise<CreatedBackgroundConversation>
  setBackgroundConversationModel(input: SetBackgroundModelInput): Promise<SetBackgroundModelResult>
  loadOlderEntries(
    conversationId: number,
    beforeEntryId: number,
    limit?: number
  ): Promise<ConversationViewLoadOlderResult>
  authorizeSubagentConversation(
    conversationId: number
  ): Promise<{ rootConversationId: number; ownerTaskId: number; cwd: string } | null>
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
  getRemoteExecutionEnv(targetId: string, remoteCwd: string): Promise<ExecutionEnv>
  openRemoteTerminal(
    targetId: string,
    options: OpenRemoteTerminalOptions
  ): Promise<RemoteTerminalSession>
  evictRemoteTarget(targetId: string): void
  onWorkspaceTrustChanged(cwd: string): Promise<void>
  reloadMcp(options?: { forceWorkspaces?: boolean }): Promise<void>
  reloadWebTools(): Promise<void>
  getMcpOAuth(): Promise<McpOAuthManager>
  getWebSearchStore(): Promise<WebSearchStore>
  replayPendingUiGates(): Promise<void>
  searchWorkspaceFiles(
    cwd: string,
    query: string,
    pageSize?: number
  ): Promise<Array<{ relativePath: string; fileName: string; dir: string }> | null>
  getActiveConversationPermission(
    fallbackCwd?: string | null
  ): Promise<ConversationPermissionState | null>
  setActiveConversationPermissionMode(
    mode: PermissionMode | null,
    fallbackCwd?: string | null
  ): Promise<ConversationPermissionState | null>
  getConversationSandboxStatus?(conversationId: number): Promise<SandboxStatus | null>
  evictGondolinConversation?(conversationId: number): Promise<void>
  close(): Promise<void>
}
