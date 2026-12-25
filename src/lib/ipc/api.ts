import type { OpenPiEventsAPI, OpenPiSessionAPI } from './apiSession'
import type { OpenPiDevPreviewAPI } from './devPreview'
import type { PolicyPreferenceKey, PolicyPreferences } from '../policyPreferences'
import type { ConversationAttachment } from './attachments'
import type { SessionSearchHit } from './sessionSearch'
import type { SandboxedArtifactDetail, SandboxedArtifactSummary } from './sandboxedArtifacts'
import type { ReviewSeenAPI } from '../reviewSeenStorage'
import type {
  AcceptSshHostKeyRequest,
  AddPermissionRuleInput,
  AddRemoteWorkspaceRequest,
  AddRemoteWorkspaceResult,
  AgentReviewSummary,
  AppUpdateStatus,
  ArchivedSessionItem,
  ArchiveSessionsResult,
  AuthImportPreview,
  AuthImportResult,
  ConversationPermissionState,
  CustomProvider,
  CustomProviderInfo,
  DeleteSessionsResult,
  FffFileResult,
  FffGrepMatch,
  FileContent,
  FileTreeResult,
  GitBranchInfo,
  GitChangedFile,
  GitCheckoutBranchResult,
  GitCreateBranchResult,
  GitFileDiff,
  GitHistoryResult,
  GitRefsResult,
  GitStashActionResult,
  GitStatusResult,
  GitSyncAction,
  GitSyncResult,
  ListDirectoryResult,
  McpCompleteSignInRequest,
  McpMutationResult,
  McpOAuthEvent,
  OutputLine,
  PermissionMode,
  PermissionRule,
  PermissionScope,
  PermissionSettingsSnapshot,
  PiSettings,
  PiUpdateCheckResult,
  PiUpdateInstallResult,
  PromptTemplate,
  ProviderInfo,
  ProviderLoginEvent,
  PtyData,
  PtyExit,
  RemotePairStart,
  RemoteStatus,
  RemoteTargetSummary,
  SaveRemoteTargetRequest,
  SaveWebSearchConfigRequest,
  ScanSshHostKeyResult,
  SetHtmlPreviewResult,
  SettingsResult,
  SkillItem,
  SlashCommandItem,
  SubagentPresetInfo,
  TaskAgentInfo,
  TestSshTargetResult,
  ThemeColors,
  ThemeTokens,
  WebToolsMutationResult,
  WebToolsStatus,
  WorkbenchContextPayload,
} from './index'

export interface OpenPiRemoteAPI {
  remoteStatus(): Promise<RemoteStatus>
  remoteSetEnabled(enabled: boolean): Promise<RemoteStatus>
  remoteSetControlEnabled(enabled: boolean): Promise<RemoteStatus>
  remoteBeginPairing(): Promise<RemotePairStart>
  remoteCancelPairing(): Promise<void>
  remoteRevokeDevice(id: number): Promise<void>
}

export interface OpenPiRemoteTargetsAPI {
  listRemoteTargets(): Promise<RemoteTargetSummary[]>
  saveRemoteTarget(input: SaveRemoteTargetRequest): Promise<RemoteTargetSummary>
  deleteRemoteTarget(id: string): Promise<boolean>
  scanSshHostKey(id: string): Promise<ScanSshHostKeyResult>
  acceptSshHostKey(input: AcceptSshHostKeyRequest): Promise<RemoteTargetSummary>
  forgetSshHostKey(id: string): Promise<RemoteTargetSummary>
  testSshTarget(id: string): Promise<TestSshTargetResult>
  addRemoteWorkspace(input: AddRemoteWorkspaceRequest): Promise<AddRemoteWorkspaceResult>
}

export interface PtySessionInfo {
  id: string
  cwd: string
  cols: number
  rows: number
  createdAt: number
  alive: boolean
  exitCode: number | null
}

export interface OpenPiTerminalAPI {
  pty: {
    create(cwd: string, cols: number, rows: number): Promise<string>
    attach?(ptyId: string): Promise<string>
    list?(): Promise<PtySessionInfo[]>
    detach?(ptyId: string): void
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    close(id: string): void
    onData(cb: (payload: PtyData) => void): () => void
    onExit(cb: (payload: PtyExit) => void): () => void
  }
  onOutputAppend(cb: (line: OutputLine) => void): () => void
  getOutputBuffer(): Promise<OutputLine[]>
  getPref(key: string): Promise<string | null>
  setPref(key: string, value: string): Promise<void>
  playSoundEffect(sound: string): Promise<void>
  checkPiUpdate(): Promise<PiUpdateCheckResult>
  installPiUpdate(latestVersion: string): Promise<PiUpdateInstallResult>
  getDefaultProjectTrust(): Promise<'ask' | 'always' | 'never'>
  setDefaultProjectTrust(defaultProjectTrust: 'ask' | 'always' | 'never'): Promise<void>
  appUpdate: {
    check(): Promise<AppUpdateStatus>
    openRelease(url: string): Promise<void>
    install(): Promise<void>
    onStatus(cb: (status: AppUpdateStatus) => void): () => void
  }
  workbenchContext: {
    update(payload: {
      visibleFile: string | null
      visibleFileAbs: string | null
      terminalOutput: string | null
    }): void
    get(): Promise<WorkbenchContextPayload>
    onChange(cb: (context: WorkbenchContextPayload) => void): () => void
  }
  getChangelog(): Promise<string | null>
}

export interface OpenPiGitAPI {
  getGitBranch(cwd: string): Promise<GitBranchInfo>
  notifyGitPanelMounted(): void
  git: {
    getStatus(cwd?: string): Promise<GitStatusResult | null>
    getDiff(
      filePath: string,
      cwd?: string,
      options?: { scope?: 'unstaged' | 'staged' | 'branch' | 'auto'; baseBranch?: string }
    ): Promise<GitFileDiff | null>
    stage(filePath: string): Promise<void>
    unstage(filePath: string): Promise<void>
    commit(
      paths: string[],
      message: string,
      push?: boolean,
      options?: { amend?: boolean; signoff?: boolean }
    ): Promise<void>
    discard(filePath: string): Promise<void>
    sync(action: GitSyncAction): Promise<GitSyncResult | null>
    getRefs(): Promise<GitRefsResult | null>
    getHistory(query?: string, limit?: number): Promise<GitHistoryResult | null>
    getCommitDiff(hash: string, path?: string, cwd?: string): Promise<GitFileDiff | null>
    checkoutBranch(branch: string): Promise<GitCheckoutBranchResult | null>
    createBranch(name: string): Promise<GitCreateBranchResult | null>
    stashApply(index: number): Promise<GitStashActionResult | null>
    stashPop(index: number): Promise<GitStashActionResult | null>
    stashDrop(index: number): Promise<GitStashActionResult | null>
    onStatusChanged(cb: (status: GitStatusResult) => void): () => void
    onFileTreeChanged(cb: () => void): () => void
    getFileTree(cwd: string): Promise<FileTreeResult | null>
    generateCommitMessage(): Promise<{ message: string } | null>
    onAgentChangedFiles(
      cb: (payload: { count: number; files: GitChangedFile[] }) => void
    ): () => void
    getGitStagedDiff(cwd?: string): Promise<Record<string, GitFileDiff> | null>
    getGitBranchDiff(baseBranch?: string, cwd?: string): Promise<Record<string, GitFileDiff> | null>
    getGitBranchBase(cwd?: string): Promise<{ base: string } | null>
    stageHunk(payload: { path: string; hunkPatch: string; cwd?: string }): Promise<unknown>
    unstageHunk(payload: { path: string; hunkPatch: string; cwd?: string }): Promise<unknown>
    revertHunk(payload: { path: string; hunkPatch: string; cwd?: string }): Promise<unknown>
  }
  agentReview: {
    list(): Promise<AgentReviewSummary>
    keep(id: string): Promise<AgentReviewSummary>
    revert(id: string): Promise<AgentReviewSummary>
    keepHunk(id: string, index: number): Promise<AgentReviewSummary>
    revertHunk(id: string, index: number): Promise<AgentReviewSummary>
    revertAll(): Promise<AgentReviewSummary>
    clear(): Promise<AgentReviewSummary>
    onChanged(cb: (payload: AgentReviewSummary) => void): () => void
  }
  readFile(relPath: string, cwd?: string): Promise<FileContent | null>
  writeFile(relPath: string, content: string, cwd?: string): Promise<void>
  deleteFile(relPath: string, cwd?: string): Promise<{ trashed: boolean }>
  renameFile(relPath: string, newName: string, cwd?: string): Promise<string>
  copyFile(relPath: string, target?: string, cwd?: string): Promise<string>
  formatFile(relPath: string, cwd?: string): Promise<string>
  revealFile(relPath: string, cwd?: string): Promise<void>
  setHtmlPreview(html: string, previousToken?: string): Promise<SetHtmlPreviewResult>
  disposeHtmlPreview(token: string): Promise<void>
  getGitRemoteUrl(): Promise<string | null>
  fff: {
    fileSearch(query: string, pageSize: number | undefined, cwd: string): Promise<FffFileResult[]>
    grep(
      query: string,
      opts?: {
        mode?: 'plain' | 'regex' | 'fuzzy'
        smartCase?: boolean
        maxMatchesPerFile?: number
        timeBudgetMs?: number
        cwd: string
      }
    ): Promise<FffGrepMatch[]>
  }
}

export interface OpenPiPermissionsAPI {
  getPermissionSettings(): Promise<PermissionSettingsSnapshot>
  setDefaultPermissionMode(
    scope: PermissionScope,
    mode: PermissionMode
  ): Promise<PermissionSettingsSnapshot>
  addPermissionRule(input: AddPermissionRuleInput): Promise<PermissionRule>
  deletePermissionRule(id: string): Promise<boolean>
  getConversationPermission(): Promise<ConversationPermissionState>
  setConversationPermissionMode(mode: PermissionMode | null): Promise<ConversationPermissionState>
  getPolicyPreferences?(): Promise<PolicyPreferences>
  setPolicyPreference?(key: PolicyPreferenceKey, value: boolean): Promise<PolicyPreferences>
}

export interface OpenPiResourcesAPI {
  listPromptTemplates(): Promise<PromptTemplate[]>
  listSlashCommands(): Promise<SlashCommandItem[]>
  getSettings(): Promise<SettingsResult>
  saveSettings(scope: 'global' | 'project', settings: PiSettings): Promise<void>
  openExternal(url: string): Promise<void>
  readThemeColors(absolutePath: string): Promise<ThemeColors | null>
  readThemeTokens(absolutePath: string): Promise<ThemeTokens | null>
  archiveSessions(paths: string[]): Promise<ArchiveSessionsResult>
  listArchivedSessions(): Promise<ArchivedSessionItem[]>
  unarchiveSessions(paths: string[]): Promise<void>
  deleteSessions(paths: string[]): Promise<DeleteSessionsResult>
  deleteSession(filePath: string): Promise<DeleteSessionsResult>
  listSkills(): Promise<SkillItem[]>
  getTaskAgents(): Promise<TaskAgentInfo[]>
  listSubagentPresets(): Promise<SubagentPresetInfo[]>
  readSkillFile(filePath: string): Promise<string | null>
  listDirectory(relPath: string): Promise<ListDirectoryResult>
  getProviders(): Promise<ProviderInfo[]>
  setProviderKey(provider: string, apiKey: string): Promise<void>
  removeProviderKey(provider: string): Promise<void>
  loginProvider(providerId: string): Promise<void>
  cancelProviderLogin(providerId?: string): Promise<void>
  logoutProvider(providerId: string): Promise<void>
  resolveProviderPrompt(providerId: string, value: string): Promise<void>
  onProviderLoginEvent(cb: (event: ProviderLoginEvent) => void): () => void
  getCustomProviders(): Promise<CustomProviderInfo[]>
  addCustomProvider(provider: CustomProvider): Promise<void>
  removeCustomProvider(id: string): Promise<void>
  previewAuthImport(): Promise<AuthImportPreview>
  importAuthJson(options?: { overwrite?: boolean }): Promise<AuthImportResult>
  getWebToolsStatus(): Promise<WebToolsStatus>
  saveWebSearchConfig(input: SaveWebSearchConfigRequest): Promise<WebToolsMutationResult>
  clearWebSearchConfig(): Promise<WebToolsMutationResult>
}

export interface OpenPiAPI
  extends
    OpenPiSessionAPI,
    OpenPiRemoteAPI,
    OpenPiRemoteTargetsAPI,
    OpenPiTerminalAPI,
    OpenPiGitAPI,
    OpenPiPermissionsAPI,
    OpenPiResourcesAPI,
    OpenPiEventsAPI {
  getMcpStdioConfirmInfo?(input: {
    name: string
  }): Promise<{ name: string; command: string; cwd?: string } | null>
  completeMcpSignIn?(payload: McpCompleteSignInRequest): Promise<McpMutationResult>
  onMcpOAuthEvent?(cb: (event: McpOAuthEvent) => void): () => void
  listConversationAttachments?(conversationId: number): Promise<ConversationAttachment[]>
  uploadConversationAttachment?(conversationId: number, file: File): Promise<ConversationAttachment>
  deleteConversationAttachment?(conversationId: number, id: string): Promise<boolean>
  searchSessionsFts?(input: {
    query: string
    workspacePath?: string
    limit?: number
  }): Promise<SessionSearchHit[]>
  listSandboxedArtifacts?(conversationId: number): Promise<SandboxedArtifactSummary[]>
  getSandboxedArtifact?(id: string): Promise<SandboxedArtifactDetail>
  setSandboxedArtifactState?(id: string, state: unknown): Promise<SandboxedArtifactDetail>
  deleteSandboxedArtifact?(id: string): Promise<boolean>
  reviewSeen?: ReviewSeenAPI
  devPreview?: OpenPiDevPreviewAPI
}
