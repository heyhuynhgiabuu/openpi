import { createTrackedEffect, createMemo, createSignal, lazy, Show, Loading } from 'solid-js'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import type { GitSyncAction, ModelInfo } from '../../lib/ipc'
import { Composer } from '../Composer'
import { ConversationPane } from '../conversation/ConversationPane'
import { TurnDiffPill } from '../conversation/TurnDiffPill'
import { SubagentWidget } from '../SubagentWidget'
import { ConversationPreviewSplit } from './ConversationPreviewSplit'
import { ConversationWorkspaceBanners } from './ConversationWorkspaceBanners'
import { OverviewCard, type OverviewCardProps } from './OverviewCard'
import { SubSessionBreadcrumb } from './SubSessionBreadcrumb'
import { useCoreSlashCommands } from './useCoreSlashCommands'
import { useTaskAgents } from './useTaskAgents'

const SessionMap = lazy(() => import('../map/SessionMap').then((m) => ({ default: m.SessionMap })))

type OpenPiSession = ReturnType<typeof useOpenPiSession>
type AgentReview = ReturnType<typeof useAgentReviewChanges>
type ConversationMessages = Parameters<typeof ConversationPane>[0]['messages']

interface ConversationWorkspaceProps {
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
  onResizePreview: (delta: number) => void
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

export function ConversationWorkspace(props: ConversationWorkspaceProps) {
  const activePreviewTab = createMemo(() => props.fm.openFiles()[props.fm.activeFileIdx()] ?? '')
  const reviewChangeCount = createMemo(() => props.agentReview.changes.length)
  const activeParentConversationId = createMemo(() =>
    parseDurableConversationId(props.activeSessionPath)
  )
  const [sessionMapOpen, setSessionMapOpen] = createSignal(false)

  const taskAgents = useTaskAgents(() => props.cwd)

  createTrackedEffect(() => {
    if (reviewChangeCount() === 0 && props.reviewSource === 'last-turn') {
      props.onReviewSourceChange('git')
    }
  })

  createTrackedEffect(() => {
    if (props.fm.activeDiff()?.path) props.onReviewSourceChange('git')
  })

  const reportError = (err: unknown) =>
    props.session.setError(err instanceof Error ? err.message : String(err))

  const coreCommands = useCoreSlashCommands(props.session, {
    onConnectProvider: () => props.onConnectProvider(),
    onOpenSessionMap: () => setSessionMapOpen(true),
    onSideQuestion: (question) => props.onOpenSideQuestion(question),
  })

  return (
    <div class="center-col">
      <main
        class={`main-panel${props.sidePanelOpen ? ' main-panel--split' : ''}${props.sidePanelOpen && props.sidePanelExpanded ? ' main-panel--side-expanded' : ''}`}
      >
        <div class="main-panel-conversation">
          <Show when={props.session.isSubSession()}>
            <SubSessionBreadcrumb
              parentStack={props.session.parentStack()}
              onPopToParent={() => void props.session.popToParent().catch(reportError)}
            />
          </Show>
          <div class="conversation-stage">
            <ConversationPane
              messages={props.messages}
              workspaceName={props.workspaceName}
              workspaceSummary={props.session.workspaceSummary}
              activeSessionPath={props.activeSessionPath}
              setBottomRef={props.session.setBottomRef}
              onFork={props.session.forkFromMessage}
              onFileClick={props.fm.openFile}
              onCancelTask={props.onCancelTask}
              onOpenSubSession={props.session.openSubSession}
              resolveTaskId={(card) => props.session.resolveTaskIdForCard(card)}
              resolveTaskStatus={(taskId) => props.session.resolveTaskStatusForTaskId(taskId)}
              onOpenWorkspace={props.session.openWorkspace}
              displayPreferences={props.displayPreferences}
              isStreaming={props.isStreaming}
              hasMoreHistoryBefore={props.session.hasMoreHistoryBefore}
              isLoadingOlderHistory={props.session.isLoadingOlderHistory}
              onLoadOlderHistory={props.session.loadOlderSessionMessages}
              scrollToMessageId={props.scrollToMessageId}
            />
            <Show when={props.overviewOpen}>
              <OverviewCard
                changeCount={props.changeCount}
                reviewChangeCount={reviewChangeCount()}
                subagents={props.session.subagents}
                todoFiles={props.session.todoFiles}
                isStreaming={props.isStreaming}
                messages={props.messages}
                cwd={props.cwd}
                onOpenReview={() => props.overviewHandlers.onOpenReview()}
                onOpenFiles={() => props.overviewHandlers.onOpenFiles()}
                onOpenChanges={() => props.overviewHandlers.onOpenChanges()}
                onOpenHistory={() => props.overviewHandlers.onOpenHistory()}
                onOpenFileSearch={() => props.overviewHandlers.onOpenFileSearch()}
                onOpenTerminal={props.overviewHandlers.onOpenTerminal}
                onOpenBrowser={props.overviewHandlers.onOpenBrowser}
                onOpenSideQuestion={props.overviewHandlers.onOpenSideQuestion}
                onOpenSubagent={(id) => props.overviewHandlers.onOpenSubagent(id)}
                onOpenFile={props.fm.openFile}
                onOpenExternal={(url) => void window.openpi.openExternal(url).catch(reportError)}
              />
            </Show>
          </div>

          <div class="widget-tray">
            <SubagentWidget
              tasks={props.session.tasks}
              subagents={props.session.subagents}
              onOpenSubagent={(childId) => props.fm.openSubagentTab(childId)}
              onStopSubagent={(selector) => props.session.stopSubagent(selector)}
            />
          </div>

          <ConversationWorkspaceBanners
            session={props.session}
            showRemoteSessionBar={props.showRemoteSessionBar}
          />

          <TurnDiffPill
            changes={props.agentReview.changes}
            onOpenReview={() => props.onOpenReview(true)}
          />

          <Composer
            input={props.session.input}
            isStreaming={props.session.isStreaming}
            awaitingPrompt={props.session.awaitingPrompt}
            isShellRunning={props.session.isShellRunning}
            queueMode={props.session.queueMode}
            workspaceName={props.workspaceName}
            promptHistory={props.promptHistory}
            steeringQueue={props.session.steeringQueue}
            followUpQueue={props.session.followUpQueue}
            setTextareaRef={props.session.setTextareaRef}
            cwd={props.cwd}
            attachedFiles={props.fm.attachedFiles()}
            onAddFile={props.fm.addAttachedFile}
            onRemoveFile={props.fm.removeAttachedFile}
            lineComments={props.fm.lineComments()}
            onRemoveLineComment={props.fm.removeLineComment}
            browserElements={props.fm.browserElements()}
            onRemoveBrowserElement={props.fm.removeBrowserElement}
            browserSelections={props.fm.browserSelections()}
            onRemoveBrowserSelection={props.fm.removeBrowserSelection}
            browserConsole={props.fm.browserConsole()}
            onRemoveBrowserConsole={props.fm.removeBrowserConsole}
            attachedImages={props.fm.attachedImages()}
            imageError={props.fm.imageError()}
            onAddImageFiles={props.fm.addAttachedImageFiles}
            onRemoveImage={props.fm.removeAttachedImage}
            onClearImageError={props.fm.clearImageError}
            loadedSkills={props.fm.loadedSkills()}
            onAddSkill={props.fm.addLoadedSkill}
            onRemoveSkill={props.fm.removeLoadedSkill}
            models={props.visibleModels}
            currentModel={props.session.currentModel}
            onSelectModel={props.session.selectModel}
            thinkingLevel={props.session.thinkingLevel}
            onThinkingLevel={props.session.selectThinkingLevel}
            onConnectProvider={props.onConnectProvider}
            onManageModels={props.onManageModels}
            onInput={props.session.setInput}
            onQueueMode={props.session.setQueueMode}
            onSend={props.fm.handleSend}
            onShellSend={() => void props.session.sendShell()}
            onAbort={() => void window.openpi.abort()}
            contextPercent={props.session.contextPercent}
            sessionStats={props.session.sessionStats}
            agentTps={props.session.agentTps ?? null}
            runUsage={props.session.runUsage}
            availableAgentTypes={taskAgents()}
            coreCommands={() => coreCommands()}
          />
        </div>

        <ConversationPreviewSplit
          fm={props.fm}
          agentReview={props.agentReview}
          cwd={props.cwd}
          workspaceName={props.workspaceName}
          activePreviewTab={activePreviewTab}
          sidePanelOpen={props.sidePanelOpen}
          sidePanelExpanded={props.sidePanelExpanded}
          onToggleExpanded={props.onToggleSidePanelExpanded}
          onCloseSidePanel={props.onCloseSidePanel}
          fileRailOpen={props.fileRailOpen}
          onToggleFileRail={props.onToggleFileRail}
          changesRailOpen={props.changesRailOpen}
          onToggleChangesRail={props.onToggleChangesRail}
          reviewSource={() => props.reviewSource}
          setReviewSource={props.onReviewSourceChange}
          onOpenReview={props.onOpenReview}
          onResizePreview={props.onResizePreview}
          previewWidth={props.previewWidth}
          onRequestFileSearch={props.onRequestFileSearch}
          onFindOpened={props.onFindOpened}
          activeParentConversationId={activeParentConversationId()}
          subagents={props.session.subagents}
          displayPreferences={props.displayPreferences}
          changeCount={props.changeCount}
          onOpenFiles={props.onOpenFiles}
          onOpenChanges={props.onOpenChanges}
          pendingSideQuestion={props.pendingSideQuestion}
          onConsumePendingSideQuestion={props.onConsumePendingSideQuestion}
          onOpenSideQuestion={props.onOpenSideQuestion}
          onOpenFullViewSubagent={(childId) =>
            void props.session.openDurableSubSession(childId).catch(reportError)
          }
          onStopSubagent={(selector) => props.session.stopSubagent(selector)}
          onSyncLabelChange={props.onSyncLabelChange}
          onSyncActionChange={props.onSyncActionChange}
          onSyncMessageChange={props.onSyncMessageChange}
        />
      </main>

      <Show when={sessionMapOpen() ? (props.session.ready?.sessionFile ?? null) : null}>
        {(sessionPath) => (
          <Loading>
            <SessionMap
              sessionPath={sessionPath()}
              leafId={props.branchLeafId}
              treeVersion={props.treeVersion}
              onClose={() => setSessionMapOpen(false)}
              isEntryLoaded={(entryId) => props.messages.some((message) => message.id === entryId)}
              onNavigate={props.onNavigateToMessage}
              onBranchFrom={props.onBranchFrom}
            />
          </Loading>
        )}
      </Show>
    </div>
  )
}
