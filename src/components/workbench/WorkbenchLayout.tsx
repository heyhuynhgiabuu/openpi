/**
 * The workbench layout: homescreen overlay, conversation workspace with unified
 * side panel and overview slot, and the bottom terminal drawer.
 */

import type { JSX } from '@solidjs/web'
import { gitChangeCount } from '../../lib/gitStats'
import { createSignal, createTrackedEffect, lazy, Loading, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { AppSessionMemos } from '../../app/appSessionMemos'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { useWorkbenchLayout } from '../../hooks/useWorkbenchLayout'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { GitSyncAction, ModelInfo, SessionListItem } from '../../lib/ipc'
import type { useSidebarChrome } from '../../app/useSidebarChrome'
import type { useAppArchive } from '../../hooks/useAppArchive'
import { Sidebar } from '../sidebar/Sidebar'
import { AppRail } from './AppRail'
import { ConversationWorkspace } from './ConversationWorkspace'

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
  sidebar: ReturnType<typeof useSidebarChrome>
  archive: ReturnType<typeof useAppArchive>
  attentionCount: number
  onOpenSearch: () => void
  onOpenSettings: () => void
  onSelectSession: (path: string) => void
  onNewSession: () => void
  onRenameSession: (path: string) => void
  /** Same source as topBar.onNewWorktreeSession — one enablement rule. */
  onNewWorktreeSession?: () => void
  homescreenOpen: boolean
  overviewOpen: boolean
  onCloseOverview?: () => void
  sidePanelOpen: boolean
  sidePanelExpanded: boolean
  onToggleSidePanelExpanded: () => void
  onCloseSidePanel: () => void
  fileRailOpen: boolean
  setFileRailOpen: (value: boolean) => void
  onToggleFileRail: () => void
  changesRailOpen: boolean
  setChangesRailOpen: (value: boolean) => void
  onToggleChangesRail: () => void
  terminalOpen: boolean
  newTerminalRequest: number
  setTerminalOpen: (value: boolean) => void
  onOpenTerminal?: () => void
  setFileSearchOpen: (value: boolean) => void
  setFileFindOpen: (value: boolean) => void
  setGitSyncLabel: (value: string) => void
  setGitSyncAction: (value: GitSyncAction | null) => void
  setGitSyncMessage: (value: string | null) => void
  requestDeleteSession: (session: Pick<SessionListItem, 'path' | 'title'>) => void
  onConnectProvider: () => void
  onManageModels: () => void
  onOpenSshWorkspace?: () => void
  sessionHeader?: JSX.Element
}) {
  const fm = props.fm
  const memos = props.memos
  const layout = props.layout
  const [terminalMounted, setTerminalMounted] = createSignal(false)
  const [reviewSource, setReviewSource] = createSignal<'git' | 'last-turn'>('git')
  const [pendingSideQuestion, setPendingSideQuestion] = createSignal<string | null>(null)

  createTrackedEffect(() => {
    if (props.terminalOpen) setTerminalMounted(true)
  })

  const changeCount = () => gitChangeCount(props.session.gitStats)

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
    fm.openReviewTab()
  }

  const openFilesSurface = () => {
    props.setFileRailOpen(true)
    fm.openFilesView()
  }

  const openChangesSurface = () => {
    props.setChangesRailOpen(true)
    openReview(false)
  }

  const openSideQuestion = (question?: string) => {
    if (question?.trim()) setPendingSideQuestion(question.trim())
    fm.openSideQuestionTab()
  }

  return (
    <div class="workbench" ref={layout.setWorkbenchRef}>
      <div class="workbench-body">
        <AppRail
          sessionsOpen={!props.sidebar.collapsed()}
          attentionCount={props.attentionCount}
          onToggleSessions={props.sidebar.toggleCollapsed}
          onOpenSearch={props.onOpenSearch}
          onSelectSession={props.onSelectSession}
          onOpenSettings={props.onOpenSettings}
        />
        <Sidebar
          width={props.sidebar.width()}
          collapsed={props.sidebar.collapsed()}
          onResize={props.sidebar.resize}
          onResizeEnd={props.sidebar.persistWidth}
          sessions={props.session.sessions}
          workspaces={props.session.workspaces}
          activeSessionPath={memos.activeSessionPath()}
          pinnedSessions={props.archive.pinnedSessions()}
          onSelectSession={props.onSelectSession}
          onNewSession={props.onNewSession}
          onNewWorktreeSession={props.onNewWorktreeSession}
          onClose={() => {
            if (!props.sidebar.collapsed()) props.sidebar.toggleCollapsed()
          }}
          onPinSession={props.archive.togglePinSession}
          onArchiveSession={(target: SessionListItem) =>
            props.archive.handleArchiveGroup(target.workspaceName || target.cwd, [target.path])
          }
          onRenameSession={props.onRenameSession}
          onDeleteSession={props.requestDeleteSession}
          archive={props.archive}
        />
        <div class="workbench-center">
          <Show
            when={props.homescreenOpen}
            fallback={
              <>
                {props.sessionHeader}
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
                    onSelectSession={props.onSelectSession}
                    onCancelTask={props.session.cancelTask}
                    branchLeafId={props.session.branchLeafId()}
                    treeVersion={props.session.treeVersion()}
                    onBranchFrom={props.session.navigateTree}
                    showRemoteSessionBar={memos.showRemoteSessionBar()}
                    promptHistory={memos.promptHistory()}
                    visibleModels={props.visibleModels()}
                    previewWidth={layout.previewWidth()}
                    sidePanelOpen={props.sidePanelOpen}
                    sidePanelExpanded={props.sidePanelExpanded}
                    onToggleSidePanelExpanded={props.onToggleSidePanelExpanded}
                    onCloseSidePanel={props.onCloseSidePanel}
                    fileRailOpen={props.fileRailOpen}
                    onToggleFileRail={props.onToggleFileRail}
                    changesRailOpen={props.changesRailOpen}
                    onToggleChangesRail={props.onToggleChangesRail}
                    reviewSource={reviewSource()}
                    onReviewSourceChange={setReviewSource}
                    onOpenReview={openReview}
                    changeCount={changeCount()}
                    onOpenFiles={openFilesSurface}
                    onOpenChanges={openChangesSurface}
                    pendingSideQuestion={pendingSideQuestion()}
                    onConsumePendingSideQuestion={() => setPendingSideQuestion(null)}
                    onOpenSideQuestion={openSideQuestion}
                    onConnectProvider={props.onConnectProvider}
                    onManageModels={props.onManageModels}
                    onResizePreview={layout.resizePreview}
                    onRequestFileSearch={() => props.setFileSearchOpen(true)}
                    onFindOpened={() => props.setFileFindOpen(false)}
                    onSyncLabelChange={props.setGitSyncLabel}
                    onSyncActionChange={props.setGitSyncAction}
                    onSyncMessageChange={props.setGitSyncMessage}
                    overviewOpen={props.overviewOpen}
                    overviewHandlers={{
                      onOpenReview: () => openReview(),
                      onOpenFiles: openFilesSurface,
                      onOpenChanges: openChangesSurface,
                      onOpenHistory: fm.openHistoryTab,
                      onOpenFileSearch: () => props.setFileSearchOpen(true),
                      onOpenTerminal: props.onOpenTerminal,
                      onOpenBrowser: runtimeCapabilities().browserAvailable
                        ? fm.openBrowserTab
                        : undefined,
                      onOpenSideQuestion: () => openSideQuestion(),
                      onOpenSubagent: (childId) => fm.openSubagentTab(childId),
                      onClose: props.onCloseOverview,
                    }}
                  />
                </div>

                <Show when={terminalMounted()}>
                  <Loading>
                    <TerminalPanel
                      cwd={memos.cwd()}
                      isOpen={props.terminalOpen}
                      newTerminalRequest={props.newTerminalRequest}
                      onClose={() => props.setTerminalOpen(false)}
                      onFocusComposer={props.session.focusComposer}
                    />
                  </Loading>
                </Show>
              </>
            }
          >
            <Loading fallback={<div class="homescreen-loading">Loading usage…</div>}>
              <Homescreen
                sessions={props.session.sessions}
                workspaces={props.session.workspaces}
                selectedWorkspacePath={props.session.selectedWorkspacePath}
                onSelectWorkspace={(path: string) => void props.session.selectWorkspace(path)}
                onOpenWorkspace={() => void props.session.openWorkspace()}
                onOpenSshWorkspace={props.onOpenSshWorkspace}
              />
            </Loading>
          </Show>
        </div>
      </div>
    </div>
  )
}
