import { createTrackedEffect, createMemo, createSignal, lazy, Show, Loading } from 'solid-js'
import { useConversationPermission } from '../../hooks/useConversationPermission'
import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import { resolveDockedConfirmConversationId } from '../../lib/extensionUiStore'
import { Composer } from '../Composer'
import { ConversationPane } from '../conversation/ConversationPane'
import { TurnDiffPill } from '../conversation/TurnDiffPill'
import { SubagentsBar } from '../SubagentsBar'
import { AskQuestionDock } from './AskQuestionDock'
import { ConfirmGateDock } from './ConfirmGateDock'
import { ConversationPreviewSplit } from './ConversationPreviewSplit'
import { ConversationWorkspaceBanners } from './ConversationWorkspaceBanners'
import { buildFloatingChatProps } from './floatingChatProps'
import { deriveForkedFromInfo, ForkedFromBanner } from './ForkedFromBanner'
import { OverviewCard } from './OverviewCard'
import type { ReviewGitSelection } from '../review/ReviewPane'
import { SubagentBlockedBanner } from './SubagentBlockedBanner'
import { SubSessionBreadcrumb } from './SubSessionBreadcrumb'
import type { ConversationWorkspaceProps } from './conversationWorkspaceTypes'
import { useCoreSlashCommands } from './useCoreSlashCommands'
import { useTaskAgents } from './useTaskAgents'

const SessionMap = lazy(() => import('../map/SessionMap').then((m) => ({ default: m.SessionMap })))

export function ConversationWorkspace(props: ConversationWorkspaceProps) {
  const activePreviewTab = createMemo(() => props.fm.openFiles()[props.fm.activeFileIdx()] ?? '')
  const reviewChangeCount = createMemo(() => props.agentReview.changes.length)
  const activeParentConversationId = createMemo(() =>
    parseDurableConversationId(props.activeSessionPath)
  )
  const permission = useConversationPermission({
    sessionKey: () => props.activeSessionPath,
    cwd: () => props.cwd,
  })
  const [sessionMapOpen, setSessionMapOpen] = createSignal(false)
  const [requestedDiffSelection, setRequestedDiffSelection] =
    createSignal<ReviewGitSelection | null>(null)

  createTrackedEffect(() => {
    void props.cwd
    setRequestedDiffSelection(null)
  })
  const openDiffForPath = (filePath: string) => {
    setRequestedDiffSelection({ path: filePath, nonce: Date.now() })
    props.onReviewSourceChange('git')
    props.fm.openReviewTab()
  }
  const taskAgents = useTaskAgents(() => props.cwd)
  const reportError = (err: unknown) =>
    props.session.setError(err instanceof Error ? err.message : String(err))
  createTrackedEffect(() => {
    if (
      (reviewChangeCount() === 0 && props.reviewSource === 'last-turn') ||
      props.fm.activeDiff()?.path
    )
      props.onReviewSourceChange('git')
  })
  const coreCommands = useCoreSlashCommands(props.session, {
    onConnectProvider: () => props.onConnectProvider(),
    onOpenSessionMap: () => setSessionMapOpen(true),
    onSideQuestion: (question) => props.onOpenSideQuestion(question),
  })

  const forkedFrom = createMemo(() =>
    deriveForkedFromInfo({
      isSubSession: props.session.isSubSession(),
      ready: props.session.ready,
      sessions: props.session.sessions,
    })
  )

  const orchestratorControl = createMemo(() =>
    props.session.isSubSession()
      ? { value: null, set: undefined }
      : { value: props.session.orchestrator, set: props.session.setOrchestrator }
  )
  const panelClass = createMemo(
    () =>
      `main-panel${props.sidePanelOpen ? ' main-panel--split' : ''}${props.sidePanelOpen && props.sidePanelExpanded ? ' main-panel--side-expanded' : ''}`
  )
  const floatingChat = () =>
    buildFloatingChatProps(props.session, props.fm, props.onToggleSidePanelExpanded, coreCommands)

  return (
    <div class="center-col">
      <main class={panelClass()}>
        <div class="main-panel-conversation">
          <Show when={props.session.isSubSession()}>
            <SubSessionBreadcrumb
              parentStack={props.session.parentStack()}
              onPopToParent={() => void props.session.popToParent().catch(reportError)}
            />
          </Show>
          <Show when={forkedFrom()}>
            {(info) => <ForkedFromBanner info={info()} onOpenParent={props.onSelectSession} />}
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
              onOpenDiff={openDiffForPath}
              onCancelTask={props.onCancelTask}
              onOpenSubSession={(sessionRef) => {
                const childId = parseDurableConversationId(sessionRef)
                if (childId !== null) props.fm.openSubagentTab(childId)
                else void props.session.openSubSession(sessionRef).catch(reportError)
              }}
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
                activeRootConversationId={activeParentConversationId()}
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
                onClose={props.overviewHandlers.onClose}
              />
            </Show>
          </div>

          <div class="widget-tray">
            <SubagentsBar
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
            onOpenReview={() => {
              setRequestedDiffSelection(null)
              props.onOpenReview(true)
            }}
          />
          <SubagentBlockedBanner
            activeRootConversationId={activeParentConversationId()}
            subagents={props.session.subagents}
            onOpenSubagent={(childId) => props.fm.openSubagentTab(childId)}
          />
          <AskQuestionDock activeConversationId={activeParentConversationId()} />
          <ConfirmGateDock
            activeConversationId={resolveDockedConfirmConversationId(
              activeParentConversationId(),
              props.sidePanelOpen,
              props.sidePanelExpanded
            )}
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
            queuedItems={props.session.queuedItems}
            onWithdrawQueued={props.session.withdrawQueuedMessage}
            onDeleteQueued={props.session.deleteQueuedMessage}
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
            orchestrator={orchestratorControl().value}
            onSetOrchestrator={orchestratorControl().set}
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
            permissionState={permission.state()}
            onSelectPermissionMode={permission.setMode}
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
          requestedDiffSelection={requestedDiffSelection()}
          onConsumeRequestedDiffSelection={() => setRequestedDiffSelection(null)}
          onOpenDiff={openDiffForPath}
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
          onStopSubagent={(selector) => props.session.stopSubagent(selector)}
          onSendSubagentMessage={(childId, message, mode) =>
            props.session.sendSubagentMessage(childId, message, mode)
          }
          onSyncLabelChange={props.onSyncLabelChange}
          onSyncActionChange={props.onSyncActionChange}
          onSyncMessageChange={props.onSyncMessageChange}
          floatingChat={floatingChat()}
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
