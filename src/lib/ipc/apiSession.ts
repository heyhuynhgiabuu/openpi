import type { ExtensionUiRequest, ExtensionUiResponse } from '../extensionUiTypes'
import type {
  AbortSubmissionRequest,
  AbortSubmissionResult,
  ActivityEntry,
  AppInfo,
  BashExecutionResult,
  ConversationViewLoadOlderResult,
  ConversationViewPatch,
  CustomizationsInventory,
  DiagnosticsBundle,
  ExportSessionBundleResult,
  McpMutationResult,
  McpOAuthServerRequest,
  McpRemoveServerRequest,
  McpSaveServerRequest,
  McpSignInResult,
  McpUpdateServerRequest,
  ModelInfo,
  NavigateSessionTreeRequest,
  NavigateSessionTreeResult,
  NetworkProxyStatus,
  NotificationItem,
  NotificationSnapshot,
  OpenSession,
  PathProtectionResult,
  PickWorkspaceResult,
  PromptImage,
  ReadTaskSessionHistory as ReadTaskSessionHistoryPayload,
  RemoteSessionUpdate,
  ResolveSubSessionPath as ResolveSubSessionPathPayload,
  SendSubagentMessageRequest,
  SendSubagentMessageResult,
  SessionError,
  SessionEvent,
  SessionHistoryPage,
  SessionInfo,
  SessionListItem,
  SessionListOptions,
  SessionReady,
  SessionStats,
  SessionTreeResponse,
  SessionTrajectoryResponse,
  SetModel,
  SetOrchestrator,
  SideQuestionAskRequest,
  SideQuestionEvent,
  StopSubagentRequest,
  StopSubagentResult,
  UsageSummary,
  UsageSummaryRequest,
  WorkspaceInfo,
  WorkspaceSummaryInfo,
  WorkspaceTrustResult,
  ArtifactUpdate,
} from './index'

export interface RemoteSessionStatusPayload {
  app: string
  status: string
  pid: number
  workspace?: string
  sessionFile?: string | null
}

export interface TaskSessionHistoryItem {
  id: string
  agentType?: string
  description?: string
  startedAt?: number
  sessionName?: string
  paneId?: string
}

export interface OpenPiSessionAPI {
  getAppInfo(): Promise<AppInfo>
  pickWorkspace(): Promise<PickWorkspaceResult>
  prompt(text: string, contextPrefix?: string, images?: PromptImage[]): Promise<void>
  steer(text: string, contextPrefix?: string, images?: PromptImage[]): Promise<void>
  followUp(text: string, contextPrefix?: string, images?: PromptImage[]): Promise<void>
  bash(command: string, excludeFromContext?: boolean): Promise<BashExecutionResult>
  abort(): Promise<void>
  abortSubmission(payload: AbortSubmissionRequest): Promise<AbortSubmissionResult>
  getModels(): Promise<ModelInfo[]>
  setModel(payload: SetModel): Promise<void>
  setThinking(level: string): Promise<void>
  setOrchestrator(payload: SetOrchestrator): Promise<void>
  getSessionStats(): Promise<SessionStats>
  getUsageSummary(request?: UsageSummaryRequest): Promise<UsageSummary>
  getWorkspaces(): Promise<WorkspaceInfo[]>
  getSessions(options?: SessionListOptions): Promise<SessionListItem[]>
  sessionActivitySnapshot(): Promise<ActivityEntry[]>
  onSessionActivityUpdate(cb: (entry: ActivityEntry) => void): () => void
  listNotifications(): Promise<NotificationItem[]>
  notificationUnreadCount(): Promise<number>
  markNotificationsRead(ids: readonly number[]): Promise<void>
  markAllNotificationsRead(): Promise<void>
  markAllActivityViewed(): Promise<void>
  onNotificationsUpdate(cb: (snapshot: NotificationSnapshot) => void): () => void
  getSessionMessages(
    path: string,
    options?: { limit?: number; beforeEntryId?: string; leafId?: string }
  ): Promise<SessionHistoryPage>
  navigateSessionTree(payload: NavigateSessionTreeRequest): Promise<NavigateSessionTreeResult>
  getSessionTree(path: string, leafId?: string): Promise<SessionTreeResponse>
  getSessionTrajectory(path: string, leafId?: string): Promise<SessionTrajectoryResponse>
  openSession(payload: OpenSession): Promise<void>
  resolveSubSessionPath(payload: ResolveSubSessionPathPayload): Promise<string | null>
  stopSubagent(payload: StopSubagentRequest): Promise<StopSubagentResult>
  sendSubagentMessage(payload: SendSubagentMessageRequest): Promise<SendSubagentMessageResult>
  resolveMostRecentSubSessionPath(payload: ReadTaskSessionHistoryPayload): Promise<string | null>
  readTaskSessionHistory(payload: ReadTaskSessionHistoryPayload): Promise<TaskSessionHistoryItem[]>
  newSession(
    cwd?: string,
    mode?: 'local' | 'worktree',
    baseBranch?: string,
    executionBackend?: 'local' | 'gondolin'
  ): Promise<void>
  getWorkspaceSummary(cwd: string): Promise<WorkspaceSummaryInfo>
  setWorkspaceTrust(cwd: string, trusted: boolean): Promise<WorkspaceTrustResult>
  checkPathProtection(
    targetPath: string,
    workspacePath?: string | null
  ): Promise<PathProtectionResult>
  getDiagnosticsBundle(): Promise<DiagnosticsBundle>
  getNetworkProxyStatus(): Promise<NetworkProxyStatus>
  exportSessionBundle(): Promise<ExportSessionBundleResult>
  getCustomizations(): Promise<CustomizationsInventory>
  saveMcpServer(payload: McpSaveServerRequest): Promise<McpMutationResult>
  updateMcpServer(payload: McpUpdateServerRequest): Promise<McpMutationResult>
  removeMcpServer(payload: McpRemoveServerRequest): Promise<McpMutationResult>
  reloadMcp(): Promise<McpMutationResult>
  signInMcpServer(payload: McpOAuthServerRequest): Promise<McpSignInResult>
  cancelMcpSignIn(payload: McpOAuthServerRequest): Promise<McpMutationResult>
  signOutMcpServer(payload: McpOAuthServerRequest): Promise<McpMutationResult>
  setSessionName(name: string): Promise<void>
  forkSession(entryId?: string): Promise<void>
  compactSession(payload?: { customInstructions?: string }): Promise<void>
  reloadSession(): Promise<void>
  getSessionInfo(): Promise<SessionInfo | null>
  copyLastAssistantText(): Promise<string | null>
  subscribeConversationView(conversationId: number): Promise<void>
  unsubscribeConversationView(conversationId: number): Promise<void>
  loadOlderConversationEntries(
    conversationId: number,
    beforeEntryId: number,
    limit?: number
  ): Promise<ConversationViewLoadOlderResult>
  sideQuestion: {
    ask(payload: SideQuestionAskRequest): Promise<{ started: boolean }>
    abort(requestId: string): Promise<{ aborted: boolean }>
    onEvent(cb: (event: SideQuestionEvent) => void): () => void
  }
}

export interface OpenPiEventsAPI {
  sendPrompt(text: string): Promise<void>
  onSessionReady(cb: (payload: SessionReady) => void): () => void
  onSessionEvent(cb: (event: SessionEvent) => void): () => void
  onConversationViewPatch(cb: (patch: ConversationViewPatch) => void): () => void
  onSessionError(cb: (error: SessionError) => void): () => void
  onSessionIndexUpdated(cb: () => void): () => void
  onRemoteSessionStatus(cb: (payload: RemoteSessionStatusPayload) => void): () => void
  onRemoteSessionUpdate(cb: (payload: RemoteSessionUpdate) => void): () => void
  onArtifactUpdate(cb: (payload: ArtifactUpdate) => void): () => void
  onFileFindShortcut(fn: () => void): () => void
  onExtensionUiRequest(cb: (request: ExtensionUiRequest) => void): () => void
  resolveExtensionUi(response: ExtensionUiResponse): Promise<void>
  onPermissionsChanged(cb: () => void): () => void
}
