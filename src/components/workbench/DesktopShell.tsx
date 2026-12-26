import { createSignal, onSettled } from 'solid-js'
import type { AppSessionMemos } from '../../app/appSessionMemos'
import type { createTopBarDerived } from '../../app/topBarDerived'
import type { useAppModals } from '../../app/useAppModals'
import type { useSidebarChrome } from '../../app/useSidebarChrome'
import type { useWorkbenchChrome } from '../../app/useWorkbenchChrome'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppArchive } from '../../hooks/useAppArchive'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useAppKeybindings } from '../../hooks/useAppKeybindings'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import type { useWorkbenchLayout } from '../../hooks/useWorkbenchLayout'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { GitSyncAction, SessionListItem } from '../../lib/ipc'
import { ConfirmDialog } from '../ConfirmDialog'
import { RefsPickerPanel } from '../git/RefsPickerPanel'
import { TopBar } from '../TopBar'
import { AppOverlays } from './AppOverlays'
import { SessionSubHeader } from './SessionSubHeader'
import { WorkbenchLayout } from './WorkbenchLayout'

type Session = ReturnType<typeof useOpenPiSession>
type Fm = ReturnType<typeof useAppFileManager>
type AgentReview = ReturnType<typeof useAgentReviewChanges>
type Layout = ReturnType<typeof useWorkbenchLayout>
type Modals = ReturnType<typeof useAppModals>
type Chrome = ReturnType<typeof useWorkbenchChrome>
type SidebarChrome = ReturnType<typeof useSidebarChrome>
type Archive = ReturnType<typeof useAppArchive>
type Keybindings = ReturnType<typeof useAppKeybindings>
type TopBarDerived = ReturnType<typeof createTopBarDerived>

export interface DesktopShellProps {
  session: Session
  fm: Fm
  agentReview: AgentReview
  layout: Layout
  memos: AppSessionMemos
  topBar: TopBarDerived
  modals: Modals
  chrome: Chrome
  sidebar: SidebarChrome
  archive: Archive
  keybindings: Keybindings
  displayPreferences: DisplayPreferences
  scrollToMessageId: string | null
  navigateToMessage: (entryId: string) => void
  attentionCount: number
  appName: string
  appVersionLabel: string | null
  pendingDelete: Pick<SessionListItem, 'path' | 'title'> | null
  onCancelDelete: () => void
  onConfirmDelete: () => void
  requestDeleteSession: (session: Pick<SessionListItem, 'path' | 'title'>) => void
  toggleSidePanel: () => void
  setGitSyncLabel: (value: string) => void
  onRegisterRenameTrigger: (fn: (() => void) | undefined) => void
}

/** Existing desktop workbench shell rendered exclusively above `768px`. */
export function DesktopShell(props: DesktopShellProps) {
  let toggleRefsRef: (() => void) | undefined
  let triggerRename: (() => void) | undefined
  onSettled(() => () => {
    triggerRename = undefined
    props.onRegisterRenameTrigger(undefined)
  })
  const [, setGitSyncAction] = createSignal<GitSyncAction | null>(null)
  const [, setGitSyncMessage] = createSignal<string | null>(null)
  const { primaryTabs } = props.topBar

  return (
    <div class={`app-shell${props.memos.conversationStreaming() ? ' agent-streaming' : ''}`}>
      <RefsPickerPanel
        cwd={props.memos.cwd()}
        registerToggle={(fn) => {
          toggleRefsRef = fn
        }}
      />
      <TopBar
        sessionName={props.memos.displayName()}
        onRenameSession={props.session.setSessionName}
        startRenameRef={(fn) => {
          triggerRename = fn
          props.onRegisterRenameTrigger(fn)
        }}
        sessionTabs={primaryTabs.sessionTabs()}
        activeSurface={primaryTabs.activeSurface()}
        onSelectHome={primaryTabs.selectHome}
        onSelectSession={primaryTabs.openOrActivateSession}
        onCloseTab={primaryTabs.closeSessionTab}
        onNewSession={primaryTabs.createSession}
      />
      <WorkbenchLayout
        sessionHeader={
          <SessionSubHeader
            workspaceName={props.memos.workspaceName()}
            workspacePath={props.memos.cwd()}
            worktreeBranch={props.memos.worktreeBranch()}
            gitBranch={props.session.gitBranch}
            gitUpstream={props.topBar.gitUpstream()}
            onOpenWorkspace={props.session.openWorkspace}
            onBranchClick={() => toggleRefsRef?.()}
            sessionName={props.memos.displayName()}
            activeSessionPath={props.memos.activeSessionPath()}
            isPinnedSession={props.topBar.isPinnedSession()}
            onRename={() => triggerRename?.()}
            onTogglePinSession={props.topBar.togglePinActive}
            onArchiveSession={props.topBar.archiveActive}
            onForkSession={props.topBar.forkActive}
            canFork={props.topBar.canForkSession()}
            onNewSession={primaryTabs.createSession}
            onNewWorktreeSession={props.topBar.onNewWorktreeSession()}
            onNewGondolinSession={props.topBar.onNewGondolinSession()}
            overviewOpen={props.chrome.overviewOpen()}
            onToggleOverview={props.chrome.toggleOverview}
            rightPanelOpen={props.chrome.sidePanelOpen()}
            onToggleRightPanel={props.toggleSidePanel}
          />
        }
        session={props.session}
        fm={props.fm}
        agentReview={props.agentReview}
        layout={props.layout}
        memos={props.memos}
        displayPreferences={props.displayPreferences}
        scrollToMessageId={props.scrollToMessageId}
        navigateToMessage={props.navigateToMessage}
        visibleModels={props.topBar.visibleModels}
        sidebar={props.sidebar}
        archive={props.archive}
        attentionCount={props.attentionCount}
        onOpenSearch={() => props.modals.setCommandPaletteOpen(true)}
        onOpenSettings={() => props.modals.openCustomizations()}
        onSelectSession={primaryTabs.openOrActivateSession}
        onNewSession={primaryTabs.createSession}
        onRenameSession={props.topBar.openAndRename}
        onNewWorktreeSession={props.topBar.onNewWorktreeSession()}
        homescreenOpen={props.modals.homescreenOpen()}
        overviewOpen={props.chrome.overviewOpen()}
        onCloseOverview={() => props.chrome.setOverviewOpen(false)}
        sidePanelOpen={props.chrome.sidePanelOpen()}
        sidePanelExpanded={props.chrome.sidePanelExpanded()}
        onToggleSidePanelExpanded={props.chrome.toggleSidePanelExpanded}
        onCloseSidePanel={props.chrome.closeSidePanel}
        fileRailOpen={props.chrome.fileRailOpen()}
        setFileRailOpen={props.chrome.setFileRailOpen}
        onToggleFileRail={props.chrome.toggleFileRail}
        changesRailOpen={props.chrome.changesRailOpen()}
        setChangesRailOpen={props.chrome.setChangesRailOpen}
        onToggleChangesRail={props.chrome.toggleChangesRail}
        terminalOpen={props.chrome.terminalOpen()}
        newTerminalRequest={props.chrome.newTerminalRequest()}
        setTerminalOpen={props.chrome.setTerminalOpen}
        onOpenTerminal={props.chrome.openTerminal}
        setFileSearchOpen={props.fm.setFileSearchOpen}
        setFileFindOpen={props.fm.setFileFindOpen}
        setGitSyncLabel={props.setGitSyncLabel}
        setGitSyncAction={setGitSyncAction}
        setGitSyncMessage={setGitSyncMessage}
        requestDeleteSession={props.requestDeleteSession}
        onConnectProvider={() => props.modals.setConnectProviderOpen(true)}
        onManageModels={() => props.modals.setManageModelsOpen(true)}
        onOpenSshWorkspace={() => props.modals.setSshModalOpen(true)}
      />
      <AppOverlays
        cwd={props.memos.cwd()}
        workspaceRoot={props.memos.workspaceRoot()}
        fileSearchOpen={props.fm.fileSearchOpen()}
        modals={props.modals}
        archivePending={props.archive.archivePending()}
        commands={props.keybindings.paletteCommands()}
        sessions={props.session.sessions}
        appName={props.appName}
        appVersionLabel={props.appVersionLabel}
        models={props.session.models}
        currentModel={props.session.currentModel}
        hiddenModels={props.fm.hiddenModels()}
        onCloseFileSearch={() => props.fm.setFileSearchOpen(false)}
        onOpenFile={props.fm.openFile}
        onOpenSession={(target) => primaryTabs.openOrActivateSession(target.path)}
        onSelectModel={props.session.selectModel}
        onError={props.session.setError}
        onProviderConnected={() => props.session.refreshModels()}
        onArchiveConfirm={(skipNext) => void props.archive.handleArchiveConfirm(skipNext)}
        onArchiveCancel={() => props.archive.setArchivePending(null)}
        onToggleHiddenModel={props.fm.toggleHiddenModel}
      />
      <ConfirmDialog
        open={props.pendingDelete !== null}
        title="Delete session?"
        message={`This will move "${props.pendingDelete?.title ?? ''}" to the OS trash. You can restore it from there if needed.`}
        confirmLabel="Delete"
        onConfirm={props.onConfirmDelete}
        onCancel={props.onCancelDelete}
      />
    </div>
  )
}
