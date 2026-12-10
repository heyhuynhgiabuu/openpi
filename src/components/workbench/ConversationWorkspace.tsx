import { createTrackedEffect, createMemo, createSignal, lazy, Show, Loading } from 'solid-js'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import { parseDurableConversationId } from '../../lib/conversationViewAdapter'
import type { ModelInfo } from '../../lib/ipc'
import { Composer } from '../Composer'
import { ConversationPane } from '../conversation/ConversationPane'
import { TurnDiffPill } from '../conversation/TurnDiffPill'
import { SubagentFileWidget, TodoListTray } from '../SubagentFileWidget'
import { SubagentWidget } from '../SubagentWidget'
import { ConversationPreviewSplit } from './ConversationPreviewSplit'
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
  showGitHistory: boolean
  onShowGitHistoryChange: (show: boolean) => void
  historyActive: boolean
  onHistoryActiveChange: (active: boolean) => void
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
        class={`main-panel${props.fm.openFiles().length > 0 || props.showGitHistory ? ' main-panel--split' : ''}`}
      >
        <div class="main-panel-conversation">
          <Show when={props.session.isSubSession()}>
            <SubSessionBreadcrumb
              parentStack={props.session.parentStack()}
              onPopToParent={() => void props.session.popToParent().catch(reportError)}
            />
          </Show>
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

          <div class="widget-tray">
            <SubagentWidget
              tasks={props.session.tasks}
              subagents={props.session.subagents}
              onOpenSubagent={(childId) => {
                props.onHistoryActiveChange(false)
                props.fm.openSubagentTab(childId)
              }}
              onStopSubagent={(selector) => props.session.stopSubagent(selector)}
            />
            <SubagentFileWidget
              artifacts={props.session.artifacts}
              onDismiss={() => props.session.clearArtifacts()}
            />
            <TodoListTray todoFiles={props.session.todoFiles} />
          </div>

          <Show when={props.showRemoteSessionBar}>
            <div class="remote-session-bar">
              <span class="remote-session-bar-dot" />
              {props.session.remoteSessionStatus?.status === 'running'
                ? 'Agent running in '
                : 'Mirroring session from '}
              <strong>
                {props.session.remoteSessionStatus?.app === 'pi-tui'
                  ? 'Pi TUI'
                  : (props.session.remoteSessionStatus?.app ?? 'another instance')}
              </strong>
              <Show when={props.session.remoteSessionStatus?.workspace}>
                {(workspace) => <span> — {workspace()}</span>}
              </Show>
            </div>
          </Show>

          <Show when={props.session.error}>
            {(getErr) => (
              <div class="error-toast">
                <span>{getErr()}</span>
                <button type="button" onClick={() => props.session.setError(null)}>
                  ×
                </button>
              </div>
            )}
          </Show>

          <Show when={props.session.taskNotification}>
            {(notif) => (
              <div
                class={{
                  'subagent-notification': true,
                  'subagent-notification--completed': notif().status === 'completed',
                  'subagent-notification--failed': notif().status === 'failed',
                }}
              >
                <span>
                  <span class="subagent-notification-icon">
                    {notif().status === 'completed' ? '✓' : '✗'}
                  </span>
                  {notif().status === 'completed' ? 'Task complete' : 'Task failed'}:{' '}
                  {notif().description}
                </span>
                <button
                  type="button"
                  class="subagent-notification-dismiss"
                  onClick={() => props.session.dismissTaskNotification()}
                >
                  ×
                </button>
              </div>
            )}
          </Show>

          <TurnDiffPill
            changes={props.agentReview.changes}
            onOpenReview={() => {
              props.onHistoryActiveChange(false)
              props.onOpenReview(true)
            }}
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

        <Show when={props.fm.openFiles().length > 0 || props.showGitHistory}>
          <ConversationPreviewSplit
            fm={props.fm}
            agentReview={props.agentReview}
            cwd={props.cwd}
            workspaceName={props.workspaceName}
            activePreviewTab={activePreviewTab}
            historyActive={() => props.historyActive}
            setHistoryActive={props.onHistoryActiveChange}
            reviewSource={() => props.reviewSource}
            setReviewSource={props.onReviewSourceChange}
            onOpenReview={props.onOpenReview}
            showGitHistory={props.showGitHistory}
            onShowGitHistoryChange={props.onShowGitHistoryChange}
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
          />
        </Show>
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
