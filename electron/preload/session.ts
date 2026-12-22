import { ipcRenderer } from 'electron'
import type {
  AbortSubmissionRequest,
  AbortSubmissionResult,
  ActivityEntry,
  AppInfo,
  BashExecutionResult,
  ConversationViewLoadOlderResult,
  CustomizationsInventory,
  DiagnosticsBundle,
  ExportSessionBundleResult,
  ModelInfo,
  NetworkProxyStatus,
  NavigateSessionTreeRequest,
  NavigateSessionTreeResult,
  NotificationItem,
  NotificationSnapshot,
  OpenSession,
  McpMutationResult,
  McpOAuthServerRequest,
  McpRemoveServerRequest,
  McpSaveServerRequest,
  McpSignInResult,
  McpUpdateServerRequest,
  PathProtectionResult,
  PickWorkspaceResult,
  PromptImage,
  ReadTaskSessionHistory as ReadTaskSessionHistoryPayload,
  ResolveSubSessionPath as ResolveSubSessionPathPayload,
  SendSubagentMessageRequest,
  SendSubagentMessageResult,
  SessionHistoryPage,
  SessionInfo,
  SessionListItem,
  SessionListOptions,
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
} from '../../src/lib/ipc'
import {
  IPC,
  abortSubmissionRequestSchema,
  abortSubmissionResultSchema,
  activityEntrySchema,
  activitySnapshotSchema,
  markNotificationsReadSchema,
  notificationListSchema,
  notificationSnapshotSchema,
  notificationUnreadCountSchema,
  setOrchestratorSchema,
  sideQuestionEventSchema,
} from '../../src/lib/ipc'

export const sessionApi = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.GET_APP_INFO),
  pickWorkspace: (): Promise<PickWorkspaceResult> => ipcRenderer.invoke(IPC.PICK_WORKSPACE),

  prompt: (text: string, contextPrefix?: string, images?: PromptImage[]): Promise<void> =>
    ipcRenderer.invoke(
      IPC.SESSION_PROMPT,
      images?.length ? { text, contextPrefix, images } : { text, contextPrefix }
    ),
  steer: (text: string, contextPrefix?: string, images?: PromptImage[]): Promise<void> =>
    ipcRenderer.invoke(
      IPC.SESSION_STEER,
      images?.length ? { text, contextPrefix, images } : { text, contextPrefix }
    ),
  followUp: (text: string, contextPrefix?: string, images?: PromptImage[]): Promise<void> =>
    ipcRenderer.invoke(
      IPC.SESSION_FOLLOW_UP,
      images?.length ? { text, contextPrefix, images } : { text, contextPrefix }
    ),
  bash: (command: string, excludeFromContext = false): Promise<BashExecutionResult> =>
    ipcRenderer.invoke(IPC.SESSION_BASH, { command, excludeFromContext }),
  abort: (): Promise<void> => ipcRenderer.invoke(IPC.SESSION_ABORT),
  abortSubmission: (payload: AbortSubmissionRequest): Promise<AbortSubmissionResult> =>
    ipcRenderer
      .invoke(IPC.ABORT_SUBMISSION, abortSubmissionRequestSchema.parse(payload))
      .then((raw) => abortSubmissionResultSchema.parse(raw)),

  getModels: (): Promise<ModelInfo[]> => ipcRenderer.invoke(IPC.GET_MODELS),
  setModel: (payload: SetModel): Promise<void> => ipcRenderer.invoke(IPC.SET_MODEL, payload),
  setThinking: (level: string): Promise<void> => ipcRenderer.invoke(IPC.SET_THINKING, { level }),
  setOrchestrator: (payload: SetOrchestrator): Promise<void> =>
    ipcRenderer.invoke(IPC.SET_ORCHESTRATOR, setOrchestratorSchema.parse(payload)),
  getSessionStats: (): Promise<SessionStats> => ipcRenderer.invoke(IPC.GET_SESSION_STATS),
  getUsageSummary: (request?: UsageSummaryRequest): Promise<UsageSummary> =>
    ipcRenderer.invoke(IPC.GET_USAGE_SUMMARY, request),

  getWorkspaces: (): Promise<WorkspaceInfo[]> => ipcRenderer.invoke(IPC.GET_WORKSPACES),

  getSessions: (options?: SessionListOptions): Promise<SessionListItem[]> =>
    ipcRenderer.invoke(IPC.GET_SESSIONS, options),
  sessionActivitySnapshot: (): Promise<ActivityEntry[]> =>
    ipcRenderer
      .invoke(IPC.SESSION_ACTIVITY_SNAPSHOT)
      .then((raw) => activitySnapshotSchema.parse(raw)),
  onSessionActivityUpdate: (cb: (entry: ActivityEntry) => void): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = activityEntrySchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.SESSION_ACTIVITY_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC.SESSION_ACTIVITY_UPDATE, handler)
  },
  listNotifications: (): Promise<NotificationItem[]> =>
    ipcRenderer.invoke(IPC.NOTIFICATIONS_LIST).then((raw) => notificationListSchema.parse(raw)),
  notificationUnreadCount: (): Promise<number> =>
    ipcRenderer
      .invoke(IPC.NOTIFICATIONS_UNREAD_COUNT)
      .then((raw) => notificationUnreadCountSchema.parse(raw)),
  markNotificationsRead: (ids: readonly number[]): Promise<void> =>
    ipcRenderer.invoke(IPC.NOTIFICATIONS_MARK_READ, markNotificationsReadSchema.parse({ ids })),
  markAllNotificationsRead: (): Promise<void> =>
    ipcRenderer.invoke(IPC.NOTIFICATIONS_MARK_ALL_READ),
  markAllActivityViewed: (): Promise<void> =>
    ipcRenderer.invoke(IPC.SESSION_ACTIVITY_MARK_ALL_VIEWED),
  onNotificationsUpdate: (cb: (snapshot: NotificationSnapshot) => void): (() => void) => {
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- preload event payloads are unknown by construction and are safeParsed on the next line.
    const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
      const parsed = notificationSnapshotSchema.safeParse(raw)
      if (parsed.success) cb(parsed.data)
    }
    ipcRenderer.on(IPC.NOTIFICATIONS_UPDATE, handler)
    return () => ipcRenderer.removeListener(IPC.NOTIFICATIONS_UPDATE, handler)
  },
  getSessionMessages: (
    path: string,
    options?: { limit?: number; beforeEntryId?: string; leafId?: string }
  ): Promise<SessionHistoryPage> =>
    ipcRenderer.invoke(IPC.GET_SESSION_MESSAGES, { path, ...options }),
  navigateSessionTree: (payload: NavigateSessionTreeRequest): Promise<NavigateSessionTreeResult> =>
    ipcRenderer.invoke(IPC.NAVIGATE_SESSION_TREE, payload),
  getSessionTree: (path: string, leafId?: string): Promise<SessionTreeResponse> =>
    ipcRenderer.invoke(IPC.GET_SESSION_TREE, { path, leafId }),
  getSessionTrajectory: (path: string, leafId?: string): Promise<SessionTrajectoryResponse> =>
    ipcRenderer.invoke(IPC.GET_SESSION_TRAJECTORY, { path, leafId }),
  openSession: (payload: OpenSession): Promise<void> =>
    ipcRenderer.invoke(IPC.OPEN_SESSION, payload),
  resolveSubSessionPath: (payload: ResolveSubSessionPathPayload): Promise<string | null> =>
    ipcRenderer.invoke(IPC.RESOLVE_SUB_SESSION_PATH, payload),
  stopSubagent: (payload: StopSubagentRequest): Promise<StopSubagentResult> =>
    ipcRenderer.invoke(IPC.STOP_SUBAGENT, payload),
  sendSubagentMessage: (payload: SendSubagentMessageRequest): Promise<SendSubagentMessageResult> =>
    ipcRenderer.invoke(IPC.SEND_SUBAGENT_MESSAGE, payload),
  resolveMostRecentSubSessionPath: (
    payload: ReadTaskSessionHistoryPayload
  ): Promise<string | null> =>
    ipcRenderer.invoke(IPC.RESOLVE_MOST_RECENT_SUB_SESSION_PATH, payload),
  readTaskSessionHistory: (
    payload: ReadTaskSessionHistoryPayload
  ): Promise<
    Array<{
      id: string
      agentType?: string
      description?: string
      startedAt?: number
      sessionName?: string
      paneId?: string
    }>
  > => ipcRenderer.invoke(IPC.READ_TASK_SESSION_HISTORY, payload),
  newSession: (cwd?: string, mode?: 'local' | 'worktree', baseBranch?: string): Promise<void> =>
    ipcRenderer.invoke(IPC.NEW_SESSION, { cwd, mode, baseBranch }),

  getWorkspaceSummary: (cwd: string): Promise<WorkspaceSummaryInfo> =>
    ipcRenderer.invoke(IPC.GET_WORKSPACE_SUMMARY, { cwd }),
  setWorkspaceTrust: (cwd: string, trusted: boolean): Promise<WorkspaceTrustResult> =>
    ipcRenderer.invoke(IPC.SET_WORKSPACE_TRUST, { cwd, trusted }),
  checkPathProtection: (
    targetPath: string,
    workspacePath?: string | null
  ): Promise<PathProtectionResult> =>
    ipcRenderer.invoke(IPC.CHECK_PATH_PROTECTION, { path: targetPath, workspacePath }),
  getDiagnosticsBundle: (): Promise<DiagnosticsBundle> =>
    ipcRenderer.invoke(IPC.GET_DIAGNOSTICS_BUNDLE),
  getNetworkProxyStatus: (): Promise<NetworkProxyStatus> =>
    ipcRenderer.invoke(IPC.GET_NETWORK_PROXY_STATUS),

  exportSessionBundle: (): Promise<ExportSessionBundleResult> =>
    ipcRenderer.invoke(IPC.EXPORT_SESSION_BUNDLE),

  getCustomizations: (): Promise<CustomizationsInventory> =>
    ipcRenderer.invoke(IPC.GET_CUSTOMIZATIONS),
  saveMcpServer: (payload: McpSaveServerRequest): Promise<McpMutationResult> =>
    ipcRenderer.invoke(IPC.MCP_SAVE_SERVER, payload),
  updateMcpServer: (payload: McpUpdateServerRequest): Promise<McpMutationResult> =>
    ipcRenderer.invoke(IPC.MCP_UPDATE_SERVER, payload),
  removeMcpServer: (payload: McpRemoveServerRequest): Promise<McpMutationResult> =>
    ipcRenderer.invoke(IPC.MCP_REMOVE_SERVER, payload),
  reloadMcp: (): Promise<McpMutationResult> => ipcRenderer.invoke(IPC.MCP_RELOAD),
  signInMcpServer: (payload: McpOAuthServerRequest): Promise<McpSignInResult> =>
    ipcRenderer.invoke(IPC.MCP_OAUTH_SIGN_IN, payload),
  cancelMcpSignIn: (payload: McpOAuthServerRequest): Promise<McpMutationResult> =>
    ipcRenderer.invoke(IPC.MCP_OAUTH_CANCEL_SIGN_IN, payload),
  signOutMcpServer: (payload: McpOAuthServerRequest): Promise<McpMutationResult> =>
    ipcRenderer.invoke(IPC.MCP_OAUTH_SIGN_OUT, payload),

  setSessionName: (name: string): Promise<void> =>
    ipcRenderer.invoke(IPC.SET_SESSION_NAME, { name }),
  forkSession: (entryId?: string): Promise<void> =>
    ipcRenderer.invoke(IPC.FORK_SESSION, entryId ? { entryId } : {}),

  compactSession: (payload: { customInstructions?: string } = {}): Promise<void> =>
    ipcRenderer.invoke(IPC.COMPACT_SESSION, payload),
  reloadSession: (): Promise<void> => ipcRenderer.invoke(IPC.RELOAD_SESSION),
  getSessionInfo: (): Promise<SessionInfo | null> => ipcRenderer.invoke(IPC.GET_SESSION_INFO),
  copyLastAssistantText: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.COPY_LAST_ASSISTANT_TEXT),
  subscribeConversationView: (conversationId: number): Promise<void> =>
    ipcRenderer.invoke(IPC.CONVERSATION_VIEW_SUBSCRIBE, { conversationId }),
  unsubscribeConversationView: (conversationId: number): Promise<void> =>
    ipcRenderer.invoke(IPC.CONVERSATION_VIEW_UNSUBSCRIBE, { conversationId }),
  loadOlderConversationEntries: (
    conversationId: number,
    beforeEntryId: number,
    limit?: number
  ): Promise<ConversationViewLoadOlderResult> =>
    ipcRenderer.invoke(IPC.CONVERSATION_VIEW_LOAD_OLDER, { conversationId, beforeEntryId, limit }),
  sideQuestion: {
    ask: (payload: SideQuestionAskRequest): Promise<{ started: boolean }> =>
      ipcRenderer.invoke(IPC.SIDE_QUESTION_ASK, payload),
    abort: (requestId: string): Promise<{ aborted: boolean }> =>
      ipcRenderer.invoke(IPC.SIDE_QUESTION_ABORT, { requestId }),
    onEvent: (cb: (event: SideQuestionEvent) => void): (() => void) => {
      const handler = (_: Electron.IpcRendererEvent, raw: unknown) => {
        const parsed = sideQuestionEventSchema.safeParse(raw)
        if (parsed.success) cb(parsed.data)
      }
      ipcRenderer.on(IPC.SIDE_QUESTION_EVENT, handler)
      return () => ipcRenderer.removeListener(IPC.SIDE_QUESTION_EVENT, handler)
    },
  },
} as const
