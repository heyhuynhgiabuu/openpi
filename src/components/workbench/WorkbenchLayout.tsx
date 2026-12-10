/**
 * The workbench layout: homescreen overlay, conversation workspace + right panel,
 * and the bottom terminal drawer. Pure prop threading — state and actions are owned
 * by App's hook composition.
 */

import { X } from '@/lib/icons'
import { createTrackedEffect, createSignal, lazy, Show, Loading } from 'solid-js'
import type { GitSyncAction, ModelInfo, SessionListItem } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { useWorkbenchLayout } from '../../hooks/useWorkbenchLayout'
import type { AppSessionMemos } from '../../app/appSessionMemos'
import { RightPanel, type RightPanelTab } from './RightPanel'
import { RightPanelOverview } from './RightPanelOverview'
import { ConversationWorkspace } from './ConversationWorkspace'
import { ResizeHandle } from '../ResizeHandle'

const Homescreen = lazy(() => import('../Homescreen').then((m) => ({ default: m.Homescreen })))
const TerminalPanel = lazy(() =>
  import('../terminal/TerminalPanel').then((m) => ({ default: m.TerminalPanel }))
)

type Session = ReturnType<typeof useOpenPiSession>
type Fm = ReturnType<typeof useAppFileManager>
type Layout = ReturnType<typeof useWorkbenchLayout>
type AgentReview = ReturnType<typeof useAgentReviewChanges>

export function WorkbenchLayout(props: {
  session: Session
  fm: Fm
  agentReview: AgentReview
  layout: Layout
  memos: AppSessionMemos
  displayPreferences: DisplayPreferences
  scrollToMessageId: string | null
  navigateToMessage: (entryId: string) => void
  visibleModels: () => ModelInfo[]
  homescreenOpen: boolean
  setHomescreenOpen: (value: boolean) => void
  overviewOpen: boolean
  setOverviewOpen: (value: boolean) => void
  rightPanelOpen: boolean
  setRightPanelOpen: (value: boolean) => void
  rightPanelTab: RightPanelTab
  setRightPanelTab: (tab: RightPanelTab) => void
  terminalOpen: boolean
  newTerminalRequest: number
  setTerminalOpen: (value: boolean) => void
  onOpenTerminal?: () => void
  gitPanelWidth: number
  setFileSearchOpen: (value: boolean) => void
  setFileFindOpen: (value: boolean) => void
  showGitHistory: boolean
  setShowGitHistory: (value: boolean) => void
  setGitSyncLabel: (value: string) => void
  setGitSyncAction: (value: GitSyncAction | null) => void
  setGitSyncMessage: (value: string | null) => void
  requestDeleteSession: (sessionPath: string) => void
  onConnectProvider: () => void
  onManageModels: () => void
  onOpenSshWorkspace?: () => void
}) {
  const fm = props.fm
  const memos = props.memos
  const layout = props.layout
  const [terminalMounted, setTerminalMounted] = createSignal(false)
  const [reviewSource, setReviewSource] = createSignal<'git' | 'last-turn'>('git')
  const [historyActive, setHistoryActive] = createSignal(false)
  const [pendingSideQuestion, setPendingSideQuestion] = createSignal<string | null>(null)

  createTrackedEffect(() => {
    if (props.terminalOpen) setTerminalMounted(true)
  })

  createTrackedEffect(() => {
    setHistoryActive(props.showGitHistory)
  })

  const changeCount = () =>
    props.session.gitStats
      ? (props.session.gitStats.changed ?? 0) + (props.session.gitStats.untracked ?? 0) || null
      : null

  const openReview = (preferLastTurn?: boolean) => {
    const useLastTurn =
      preferLastTurn === true
        ? props.agentReview.changes.length > 0
        : preferLastTurn === undefined &&
          props.agentReview.changes.length > 0 &&
          !fm.activeDiff()?.path
    if (useLastTurn) {
      fm.setActiveDiff(null)
      fm.setCommitDiffHash(null)
      setReviewSource('last-turn')
    } else {
      setReviewSource('git')
    }
    setHistoryActive(false)
    fm.openReviewTab()
  }

  const openRightTab = (tab: RightPanelTab) => {
    props.setOverviewOpen(false)
    props.setRightPanelOpen(true)
    props.setRightPanelTab(tab)
  }

  const openHistory = () => {
    props.setShowGitHistory(true)
    setHistoryActive(true)
  }

  const openSideQuestion = (question?: string) => {
    setHistoryActive(false)
    if (question?.trim()) setPendingSideQuestion(question.trim())
    fm.openSideQuestionTab()
  }

  return (
    <div class="workbench" ref={layout.setWorkbenchRef}>
      {/* ── Homescreen (full-width overlay) ── */}
      <Show when={props.homescreenOpen}>
        <Loading fallback={<div class="homescreen-loading">Loading sessions…</div>}>
          <Homescreen
            sessions={props.session.sessions}
            workspaces={props.session.workspaces}
            selectedWorkspacePath={props.session.selectedWorkspacePath}
            activeSessionPath={memos.activeSessionPath()}
            onSelectSession={(path: string) =>
              void props.session.openExistingSession({ path } as SessionListItem)
            }
            onNewSession={() =>
              void props.session
                .createNewSession()
                .then(() => props.setHomescreenOpen(false))
                .catch(() => undefined)
            }
            onNewWorktreeSession={
              !isRemoteWorkspaceKey(props.session.selectedWorkspacePath ?? memos.cwd())
                ? () =>
                    void props.session
                      .createNewSession('worktree')
                      .then(() => props.setHomescreenOpen(false))
                      .catch(() => undefined)
                : undefined
            }
            onSelectWorkspace={(path: string) => void props.session.selectWorkspace(path)}
            onOpenWorkspace={() => void props.session.openWorkspace()}
            onOpenSshWorkspace={props.onOpenSshWorkspace}
            onDeleteSession={props.requestDeleteSession}
            onClose={() => props.setHomescreenOpen(false)}
          />
        </Loading>
      </Show>

      {/* ── Normal workspace (hidden when homescreen is open) ── */}
      <Show when={!props.homescreenOpen}>
        <div class="workbench-main">
          <ConversationWorkspace
            session={props.session}
            agentReview={props.agentReview}
            fm={fm}
            cwd={memos.cwd()}
            workspaceName={memos.workspaceName()}
            activeSessionPath={memos.activeSessionPath()}
            messages={memos.conversationMessages()}
            isStreaming={memos.conversationStreaming()}
            displayPreferences={props.displayPreferences}
            scrollToMessageId={props.scrollToMessageId}
            onNavigateToMessage={props.navigateToMessage}
            onCancelTask={props.session.cancelTask}
            branchLeafId={props.session.branchLeafId()}
            treeVersion={props.session.treeVersion()}
            onBranchFrom={props.session.navigateTree}
            showRemoteSessionBar={memos.showRemoteSessionBar()}
            promptHistory={memos.promptHistory()}
            visibleModels={props.visibleModels()}
            previewWidth={layout.previewWidth()}
            showGitHistory={props.showGitHistory}
            onShowGitHistoryChange={props.setShowGitHistory}
            historyActive={historyActive()}
            onHistoryActiveChange={setHistoryActive}
            reviewSource={reviewSource()}
            onReviewSourceChange={setReviewSource}
            onOpenReview={openReview}
            changeCount={changeCount()}
            onOpenFiles={() => openRightTab('files')}
            onOpenChanges={() => openRightTab('changes')}
            pendingSideQuestion={pendingSideQuestion()}
            onConsumePendingSideQuestion={() => setPendingSideQuestion(null)}
            onOpenSideQuestion={openSideQuestion}
            onConnectProvider={props.onConnectProvider}
            onManageModels={props.onManageModels}
            onResizePreview={layout.resizePreview}
            onRequestFileSearch={() => props.setFileSearchOpen(true)}
            onFindOpened={() => props.setFileFindOpen(false)}
          />

          <Show when={props.overviewOpen}>
            <aside class="overview-float-card" aria-label="Overview Panel">
              <div class="overview-float-header">
                <span class="overview-float-title">Overview</span>
                <button
                  type="button"
                  class="overview-float-close"
                  aria-label="Close Overview Panel"
                  title="Close Overview Panel"
                  onClick={() => props.setOverviewOpen(false)}
                >
                  <X size={13} />
                </button>
              </div>
              <RightPanelOverview
                changeCount={changeCount()}
                reviewChangeCount={props.agentReview.changes.length}
                subagents={props.session.subagents}
                onOpenReview={() => {
                  props.setOverviewOpen(false)
                  openReview()
                }}
                onOpenFiles={() => openRightTab('files')}
                onOpenChanges={() => openRightTab('changes')}
                onOpenHistory={() => {
                  props.setOverviewOpen(false)
                  openHistory()
                }}
                onOpenFileSearch={() => props.setFileSearchOpen(true)}
                onOpenTerminal={props.onOpenTerminal}
                onOpenSideQuestion={() => {
                  props.setOverviewOpen(false)
                  openSideQuestion()
                }}
                onOpenSubagent={(childId) => {
                  props.setOverviewOpen(false)
                  setHistoryActive(false)
                  fm.openSubagentTab(childId)
                }}
              />
            </aside>
          </Show>

          <Show when={props.rightPanelOpen}>
            <ResizeHandle direction="horizontal" onResize={layout.resizeRightPanel} />
            <RightPanel
              visible
              cwd={memos.cwd()}
              width={props.gitPanelWidth}
              activeTab={props.rightPanelTab}
              onActiveTabChange={props.setRightPanelTab}
              onResize={layout.resizeRightPanel}
              changeCount={changeCount()}
              onDiffOpen={(diff, files, index) => {
                setHistoryActive(false)
                fm.handleDiffOpen(diff, files, index)
              }}
              onCommitFileClick={(hash, filePath, allFilePaths) => {
                setHistoryActive(false)
                fm.openCommitDiff(hash, filePath, allFilePaths)
              }}
              onFileClick={(relPath) => {
                setHistoryActive(false)
                fm.openFile(relPath)
              }}
              onFileDeleted={fm.closeDeletedFilePreviews}
              onFileRenamed={fm.renameFileInPreviews}
              onSyncLabelChange={props.setGitSyncLabel}
              onSyncActionChange={props.setGitSyncAction}
              onSyncMessageChange={props.setGitSyncMessage}
              onOpenHistory={openHistory}
            />
          </Show>
        </div>

        <Show when={terminalMounted()}>
          <Loading>
            <TerminalPanel
              cwd={memos.cwd()}
              isOpen={props.terminalOpen}
              newTerminalRequest={props.newTerminalRequest}
              onClose={() => props.setTerminalOpen(false)}
            />
          </Loading>
        </Show>
      </Show>
    </div>
  )
}
