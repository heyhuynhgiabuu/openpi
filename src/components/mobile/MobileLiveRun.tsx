import { ArrowLeft, GitBranch, MoreHorizontal } from '@/lib/icons'
import { createMemo, createSignal, Show } from 'solid-js'
import type { AppSessionMemos } from '../../app/appSessionMemos'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import { useConversationPermission } from '../../hooks/useConversationPermission'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import { gitChangeCount } from '../../lib/gitStats'
import type { ModelInfo } from '../../lib/ipc'
import { Composer } from '../Composer'
import { ConversationPane } from '../conversation/ConversationPane'
import { AskQuestionDock } from '../workbench/AskQuestionDock'
import { ConfirmGateDock } from '../workbench/ConfirmGateDock'
import { ConversationWorkspaceBanners } from '../workbench/ConversationWorkspaceBanners'
import { deriveForkedFromInfo, ForkedFromBanner } from '../workbench/ForkedFromBanner'
import { SubagentBlockedBanner } from '../workbench/SubagentBlockedBanner'
import { SubSessionBreadcrumb } from '../workbench/SubSessionBreadcrumb'
import { useCoreSlashCommands } from '../workbench/useCoreSlashCommands'
import { useTaskAgents } from '../workbench/useTaskAgents'
import { MobileRunMenuSheet } from './MobileRunMenuSheet'

type Session = ReturnType<typeof useOpenPiSession>
type Fm = ReturnType<typeof useAppFileManager>
type AgentReview = ReturnType<typeof useAgentReviewChanges>

export interface MobileLiveRunProps {
  session: Session
  fm: Fm
  agentReview: AgentReview
  memos: AppSessionMemos
  displayPreferences: DisplayPreferences
  visibleModels: () => ModelInfo[]
  isPinned: boolean
  onBack: () => void
  onOpenDiff: (path?: string) => void
  onOpenPreview: () => void
  onOpenSession: (path: string) => void
  onNewSession: () => void
  onNewWorktreeSession?: () => void
  onTogglePin: () => void
  onArchive: () => void
  onOpenSettings: () => void
  onConnectProvider: () => void
  onManageModels: () => void
}

export function MobileLiveRun(props: MobileLiveRunProps) {
  const [menuOpen, setMenuOpen] = createSignal(false)
  const activeConversationId = createMemo(() =>
    parseDurableConversationId(props.memos.activeSessionPath())
  )
  const permission = useConversationPermission({
    sessionKey: () => props.memos.activeSessionPath(),
    cwd: () => props.memos.cwd(),
  })
  const taskAgents = useTaskAgents(() => props.memos.cwd())
  const coreCommands = useCoreSlashCommands(props.session, {
    onConnectProvider: props.onConnectProvider,
    onOpenSettings: props.onOpenSettings,
    onOpenResumeDialog: props.onBack,
  })
  const reportError = (err: unknown) =>
    props.session.setError(err instanceof Error ? err.message : String(err))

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

  const diffBadge = createMemo(() => {
    const stats = props.session.gitStats
    if (stats && (stats.added > 0 || stats.removed > 0)) {
      return `Diff (+${stats.added}/-${stats.removed})`
    }
    const count = gitChangeCount(stats) ?? props.agentReview.changes.length
    return count > 0 ? `Diff (${count})` : 'Diff'
  })

  const branchLabel = createMemo(() => props.memos.worktreeBranch() || props.session.gitBranch)

  return (
    <div class="mobile-surface mobile-live-run" data-mobile-surface="run">
      <header class="mobile-header">
        <button
          type="button"
          class="mobile-icon-btn"
          aria-label="Back to Inbox"
          onClick={props.onBack}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <div class="mobile-header-title-wrap">
          <div class="mobile-header-title">{props.memos.displayName()}</div>
          <Show when={branchLabel()}>
            {(branch) => (
              <div class="mobile-header-sub">
                <GitBranch size={11} aria-hidden="true" />
                <span>{branch()}</span>
              </div>
            )}
          </Show>
        </div>
        <button type="button" class="mobile-diff-btn" onClick={() => props.onOpenDiff()}>
          {diffBadge()}
        </button>
        <button
          type="button"
          class="mobile-icon-btn"
          aria-label="Session menu"
          onClick={() => setMenuOpen(true)}
        >
          <MoreHorizontal size={18} aria-hidden="true" />
        </button>
      </header>

      <div class="mobile-live-run-body">
        <Show when={props.session.isSubSession()}>
          <SubSessionBreadcrumb
            parentStack={props.session.parentStack()}
            onPopToParent={() => void props.session.popToParent().catch(reportError)}
          />
        </Show>
        <Show when={forkedFrom()}>
          {(info) => <ForkedFromBanner info={info()} onOpenParent={props.onOpenSession} />}
        </Show>
        <div class="conversation-stage">
          <ConversationPane
            messages={props.memos.conversationMessages()}
            workspaceName={props.memos.workspaceName()}
            workspaceSummary={props.session.workspaceSummary}
            activeSessionPath={props.memos.activeSessionPath()}
            setBottomRef={props.session.setBottomRef}
            onFork={props.session.forkFromMessage}
            onOpenDiff={(filePath) => props.onOpenDiff(filePath)}
            onCancelTask={props.session.cancelTask}
            onOpenSubSession={(sessionRef) => {
              const childId = parseDurableConversationId(sessionRef)
              if (childId !== null)
                void props.session.openDurableSubSession(childId).catch(reportError)
              else void props.session.openSubSession(sessionRef).catch(reportError)
            }}
            resolveTaskId={(card) => props.session.resolveTaskIdForCard(card)}
            resolveTaskStatus={(taskId) => props.session.resolveTaskStatusForTaskId(taskId)}
            onOpenWorkspace={props.session.openWorkspace}
            displayPreferences={props.displayPreferences}
            isStreaming={props.memos.conversationStreaming()}
            hasMoreHistoryBefore={props.session.hasMoreHistoryBefore}
            isLoadingOlderHistory={props.session.isLoadingOlderHistory}
            onLoadOlderHistory={props.session.loadOlderSessionMessages}
          />
        </div>
      </div>

      <div class="mobile-live-run-dock">
        <ConversationWorkspaceBanners
          session={props.session}
          showRemoteSessionBar={props.memos.showRemoteSessionBar()}
        />
        <SubagentBlockedBanner
          activeRootConversationId={activeConversationId()}
          subagents={props.session.subagents}
          compact
          onOpenSubagent={(childId) =>
            void props.session.openDurableSubSession(childId).catch(reportError)
          }
        />
        <AskQuestionDock activeConversationId={activeConversationId()} />
        <ConfirmGateDock activeConversationId={activeConversationId()} />
        <div class="mobile-live-run-composer">
          <Composer
            input={props.session.input}
            isStreaming={props.session.isStreaming}
            awaitingPrompt={props.session.awaitingPrompt}
            isShellRunning={props.session.isShellRunning}
            queueMode={props.session.queueMode}
            workspaceName={props.memos.workspaceName()}
            promptHistory={props.memos.promptHistory()}
            steeringQueue={props.session.steeringQueue}
            followUpQueue={props.session.followUpQueue}
            queuedItems={props.session.queuedItems}
            onWithdrawQueued={props.session.withdrawQueuedMessage}
            onDeleteQueued={props.session.deleteQueuedMessage}
            setTextareaRef={props.session.setTextareaRef}
            cwd={props.memos.cwd()}
            conversationId={activeConversationId()}
            attachedFiles={props.fm.attachedFiles()}
            onAddFile={props.fm.addAttachedFile}
            onRemoveFile={props.fm.removeAttachedFile}
            lineComments={props.fm.lineComments()}
            onRemoveLineComment={props.fm.removeLineComment}
            attachedImages={props.fm.attachedImages()}
            imageError={props.fm.imageError()}
            onAddImageFiles={props.fm.addAttachedImageFiles}
            onRemoveImage={props.fm.removeAttachedImage}
            onClearImageError={props.fm.clearImageError}
            loadedSkills={props.fm.loadedSkills()}
            onAddSkill={props.fm.addLoadedSkill}
            onRemoveSkill={props.fm.removeLoadedSkill}
            models={props.visibleModels()}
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
      </div>

      <MobileRunMenuSheet
        open={menuOpen()}
        isPinned={props.isPinned}
        onClose={() => setMenuOpen(false)}
        onOpenPreview={props.onOpenPreview}
        onNewSession={props.onNewSession}
        onNewWorktreeSession={props.onNewWorktreeSession}
        onTogglePin={props.onTogglePin}
        onArchive={props.onArchive}
        onOpenSettings={props.onOpenSettings}
      />
    </div>
  )
}
