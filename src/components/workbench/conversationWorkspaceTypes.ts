import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type {
  GitSyncAction,
  ModelInfo,
  OpenPiSubagentNode,
  SendSubagentMessageResult,
} from '../../lib/ipc'
import type { ConversationPane } from '../conversation/ConversationPane'
import type { ReviewGitSelection } from '../review/ReviewPane'
import type { FloatingChatInputProps } from './FloatingChatInput'
import type { OverviewCardProps } from './OverviewCard'

type OpenPiSession = ReturnType<typeof useOpenPiSession>
type AgentReview = ReturnType<typeof useAgentReviewChanges>
type ConversationMessages = Parameters<typeof ConversationPane>[0]['messages']

export interface ConversationPreviewSplitProps {
  fm: ReturnType<typeof useAppFileManager>
  agentReview: AgentReview
  cwd: string
  workspaceName: string
  activePreviewTab: () => string
  sidePanelOpen: boolean
  sidePanelExpanded: boolean
  onToggleExpanded: () => void
  onCloseSidePanel: () => void
  fileRailOpen: boolean
  onToggleFileRail: () => void
  changesRailOpen: boolean
  onToggleChangesRail: () => void
  reviewSource: () => 'git' | 'last-turn'
  setReviewSource: (value: 'git' | 'last-turn') => void
  onOpenReview: (preferLastTurn?: boolean) => void
  requestedDiffSelection?: ReviewGitSelection | null
  onConsumeRequestedDiffSelection?: () => void
  onOpenDiff?: (filePath: string) => void
  onResizePreview: (delta: number, minWidth?: number, maxWidth?: number) => void
  previewWidth: number
  onRequestFileSearch: () => void
  onFindOpened: () => void
  activeParentConversationId: number | null
  subagents: readonly OpenPiSubagentNode[]
  displayPreferences: DisplayPreferences
  changeCount: number | null
  onOpenFiles: () => void
  onOpenChanges: () => void
  pendingSideQuestion: string | null
  onConsumePendingSideQuestion: () => void
  onOpenSideQuestion: (question?: string) => void
  onStopSubagent?: (selector: { name?: string; childConversationId?: number }) => Promise<void>
  onSendSubagentMessage?: (
    childConversationId: number,
    message: string,
    mode: 'steer' | 'followUp'
  ) => Promise<SendSubagentMessageResult>
  onSyncLabelChange?: (label: string) => void
  onSyncActionChange?: (action: GitSyncAction | null) => void
  onSyncMessageChange?: (message: string | null) => void
  floatingChat?: FloatingChatInputProps
}

export interface ConversationWorkspaceProps {
  session: OpenPiSession
  agentReview: AgentReview
  cwd: string
  workspaceName: string
  activeSessionPath: string | null
  messages: ConversationMessages
  isStreaming: boolean
  displayPreferences: DisplayPreferences
  scrollToMessageId: string | null
  onNavigateToMessage: (entryId: string) => void
  onSelectSession: (path: string) => void
  onCancelTask: (taskId: string) => Promise<void>
  branchLeafId: string | null
  treeVersion: number
  onBranchFrom: (entryId: string) => Promise<void>
  showRemoteSessionBar: boolean
  promptHistory: string[]
  visibleModels: ModelInfo[]
  previewWidth: number
  sidePanelOpen: boolean
  sidePanelExpanded: boolean
  onToggleSidePanelExpanded: () => void
  onCloseSidePanel: () => void
  fileRailOpen: boolean
  onToggleFileRail: () => void
  changesRailOpen: boolean
  onToggleChangesRail: () => void
  reviewSource: 'git' | 'last-turn'
  onReviewSourceChange: (source: 'git' | 'last-turn') => void
  onOpenReview: (preferLastTurn?: boolean) => void
  changeCount: number | null
  onOpenFiles: () => void
  onOpenChanges: () => void
  pendingSideQuestion: string | null
  onConsumePendingSideQuestion: () => void
  onOpenSideQuestion: (question?: string) => void
  onConnectProvider: () => void
  onManageModels: () => void
  onResizePreview: (delta: number, minWidth?: number, maxWidth?: number) => void
  onRequestFileSearch: () => void
  onFindOpened: () => void
  onSyncLabelChange?: (label: string) => void
  onSyncActionChange?: (action: GitSyncAction | null) => void
  onSyncMessageChange?: (message: string | null) => void
  overviewOpen: boolean
  overviewHandlers: Omit<
    OverviewCardProps,
    | 'changeCount'
    | 'reviewChangeCount'
    | 'subagents'
    | 'messages'
    | 'cwd'
    | 'onOpenFile'
    | 'onOpenExternal'
  >
  fm: ReturnType<typeof useAppFileManager>
}
