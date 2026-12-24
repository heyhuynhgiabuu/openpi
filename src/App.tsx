import { createMemo, createSignal, lazy, Loading, Show } from 'solid-js'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ExtensionUiOverlay } from './components/ExtensionUiOverlay'
import { RefsPickerPanel } from './components/git/RefsPickerPanel'
import { TopBar } from './components/TopBar'
import { Welcome } from './components/Welcome'
import { AppOverlays } from './components/workbench/AppOverlays'
import { SessionSubHeader } from './components/workbench/SessionSubHeader'
import { WorkbenchLayout } from './components/workbench/WorkbenchLayout'
import { useAgentReviewChanges } from './hooks/useAgentReviewChanges'
import { useAppArchive } from './hooks/useAppArchive'
import { useAppFileManager } from './hooks/useAppFileManager'
import { useAppKeybindings } from './hooks/useAppKeybindings'
import { useAppPrefs } from './hooks/useAppPrefs'
import { useOpenPiSession } from './hooks/useOpenPiSession'
import { useWorkbenchLayout } from './hooks/useWorkbenchLayout'
import { registerAppGlobalListeners } from './app/appGlobalListeners'
import { createAppSessionMemos } from './app/appSessionMemos'
import { useHomescreenDelete } from './app/useHomescreenDelete'
import { useAppModals } from './app/useAppModals'
import { createSidePanelToggles, useWorkbenchChrome } from './app/useWorkbenchChrome'
import { useSidebarChrome } from './app/useSidebarChrome'
import { createTopBarDerived } from './app/topBarDerived'
import { useWorkbenchContextBridge } from './app/useWorkbenchContextBridge'
import { useAttentionCount } from './hooks/useAttentionCount'
import { useSessionActivity } from './hooks/useSessionActivity'

const SshWorkspaceModal = lazy(() =>
  import('./components/remote/SshWorkspaceModal').then((m) => ({ default: m.SshWorkspaceModal }))
)
import { parseDurableConversationId } from './lib/conversationViewAdapter'
import { runtimeCapabilities } from './lib/daemon/runtimeCapabilities'
import { resolveDockedConfirmConversationId } from './lib/extensionUiStore'
import { DEFAULT_DISPLAY_PREFERENCES, type DisplayPreferences } from './lib/displayPreferences'
import type { AppInfo, GitSyncAction } from './lib/ipc'
import type { KeybindingOverrides } from './lib/keybindings'

export default function App() {
  const session = useOpenPiSession()
  const agentReview = useAgentReviewChanges()
  const modals = useAppModals()
  const chrome = useWorkbenchChrome()
  const activity = useSessionActivity()
  const attentionCount = useAttentionCount()
  const sidebar = useSidebarChrome({ sidePanelExpanded: chrome.sidePanelExpanded })
  const [scrollToMessageId, setScrollToMessageId] = createSignal<string | null>(null)
  // ConversationPane strips the `:` suffix; the nonce makes a repeat jump re-fire.
  const navigateToMessage = (entryId: string) => setScrollToMessageId(`${entryId}:${Date.now()}`)
  const layout = useWorkbenchLayout()
  const fileManager = useAppFileManager({
    cwd: () => session.selectedWorkspacePath ?? '',
    input: () => session.input,
    send: (prefix, images) => void session.send(prefix, images),
    sessionKey: () => session.ready?.sessionFile ?? null,
    onTabActivated: chrome.openSidePanel,
    onLastTabClosed: chrome.closeSidePanel,
  })
  const { toggleSidePanel, toggleChangesPanel } = createSidePanelToggles(chrome, fileManager)
  const { pendingDelete, setPendingDelete, requestDeleteSession, confirmDeleteSession } =
    useHomescreenDelete(session)
  const [gitSyncLabel, setGitSyncLabel] = createSignal<string>('')
  let toggleRefsRef: (() => void) | undefined
  const [, setGitSyncAction] = createSignal<GitSyncAction | null>(null)
  const [, setGitSyncMessage] = createSignal<string | null>(null)
  const archive = useAppArchive()
  const [displayPreferences, setDisplayPreferences] = createSignal<DisplayPreferences>({
    ...DEFAULT_DISPLAY_PREFERENCES,
  })
  const [customKeybindings, setCustomKeybindings] = createSignal<KeybindingOverrides>({})
  let triggerRename: (() => void) | undefined
  const keybindings = useAppKeybindings({
    customKeybindings,
    setCommandPaletteOpen: modals.setCommandPaletteOpen,
    setTerminalOpen: chrome.setTerminalOpen,
    setNewTerminalRequest: chrome.setNewTerminalRequest,
    isSidePanelOpen: chrome.sidePanelOpen,
    onToggleSidePanel: toggleSidePanel,
    onToggleChangesPanel: toggleChangesPanel,
    toggleOverviewPanel: chrome.toggleOverview,
    setFileSearchOpen: fileManager.setFileSearchOpen,
    setFileFindOpen: fileManager.setFileFindOpen,
    openCustomizations: modals.openCustomizations,
    toggleSidebar: sidebar.toggleCollapsed,
    openFiles: fileManager.openFiles,
    activeFileIdx: fileManager.activeFileIdx,
    closeFile: fileManager.closeFile,
    // TopBar registers its rename starter after this runs; read it when the shortcut fires.
    triggerRename: () => triggerRename?.(),
    isStreaming: () => session.isStreaming,
    createNewSession: (mode, baseBranch) => {
      if (modals.homescreenOpen()) modals.setHomescreenOpen(false)
      return session.createNewSession(mode, baseBranch)
    },
    openWorkspace: () => session.openWorkspace(),
    openSshWorkspace: () => modals.setSshModalOpen(true),
  })
  const [appInfo, setAppInfo] = createSignal<AppInfo | null>(null)
  const appPrefs = useAppPrefs({ setAppInfo, setDisplayPreferences, setCustomKeybindings })
  const appName = createMemo(() => appInfo()?.name ?? 'Coca')
  const appVersionLabel = createMemo(() => {
    const info = appInfo()
    return info ? `v${info.version}${info.releaseChannel ? ` · ${info.releaseChannel}` : ''}` : null
  })
  useWorkbenchContextBridge(fileManager, session, chrome.sidePanelOpen)
  registerAppGlobalListeners({
    session,
    archive,
    fileManager,
    setCommandPaletteOpen: modals.setCommandPaletteOpen,
    appPrefs,
    keybindings,
    setHiddenModels: fileManager.setHiddenModels,
    setFileFindOpen: fileManager.setFileFindOpen,
    setHomescreenOpen: modals.setHomescreenOpen,
    expandSidebar: sidebar.expand,
    openCustomizations: modals.openCustomizations,
    setConnectProviderOpen: modals.setConnectProviderOpen,
  })
  const activeRootConversationId = createMemo(() =>
    session.ready && !modals.homescreenOpen()
      ? parseDurableConversationId(session.ready.sessionFile)
      : null
  )
  const openSsh = () => modals.setSshModalOpen(true)
  return (
    <>
      <Show
        when={session.ready}
        fallback={
          <Welcome
            appName={appName()}
            appVersionLabel={appVersionLabel()}
            onOpen={session.openWorkspace}
            onOpenSshWorkspace={runtimeCapabilities().canPickNativeWorkspace ? openSsh : undefined}
            error={session.error}
          />
        }
      >
        {(getReady) => {
          const memos = createAppSessionMemos(session, getReady)
          const topBar = createTopBarDerived({
            session,
            memos,
            archive,
            fileManager,
            gitSyncLabel,
            triggerRename: () => triggerRename,
            homescreenOpen: modals.homescreenOpen,
            onOpenHome: () => modals.setHomescreenOpen(true),
            onExitHomescreen: () => modals.setHomescreenOpen(false),
            activity,
            customKeybindings,
          })
          const { primaryTabs } = topBar
          return (
            <div class={`app-shell${memos.conversationStreaming() ? ' agent-streaming' : ''}`}>
              <RefsPickerPanel
                cwd={memos.cwd()}
                registerToggle={(fn) => {
                  toggleRefsRef = fn
                }}
              />
              <TopBar
                sessionName={memos.displayName()}
                onRenameSession={session.setSessionName}
                startRenameRef={(fn) => {
                  triggerRename = fn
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
                    workspaceName={memos.workspaceName()}
                    workspacePath={memos.cwd()}
                    worktreeBranch={memos.worktreeBranch()}
                    gitBranch={session.gitBranch}
                    gitUpstream={topBar.gitUpstream()}
                    onOpenWorkspace={session.openWorkspace}
                    onBranchClick={() => toggleRefsRef?.()}
                    sessionName={memos.displayName()}
                    activeSessionPath={memos.activeSessionPath()}
                    isPinnedSession={topBar.isPinnedSession()}
                    onRename={() => triggerRename?.()}
                    onTogglePinSession={topBar.togglePinActive}
                    onArchiveSession={topBar.archiveActive}
                    onForkSession={topBar.forkActive}
                    canFork={topBar.canForkSession()}
                    onNewSession={primaryTabs.createSession}
                    onNewWorktreeSession={topBar.onNewWorktreeSession()}
                    overviewOpen={chrome.overviewOpen()}
                    onToggleOverview={chrome.toggleOverview}
                    rightPanelOpen={chrome.sidePanelOpen()}
                    onToggleRightPanel={toggleSidePanel}
                  />
                }
                session={session}
                fm={fileManager}
                agentReview={agentReview}
                layout={layout}
                memos={memos}
                displayPreferences={displayPreferences()}
                scrollToMessageId={scrollToMessageId()}
                navigateToMessage={navigateToMessage}
                visibleModels={topBar.visibleModels}
                sidebar={sidebar}
                archive={archive}
                attentionCount={attentionCount()}
                onOpenSearch={() => modals.setCommandPaletteOpen(true)}
                onOpenSettings={() => modals.openCustomizations()}
                onSelectSession={primaryTabs.openOrActivateSession}
                onNewSession={primaryTabs.createSession}
                onRenameSession={topBar.openAndRename}
                onNewWorktreeSession={topBar.onNewWorktreeSession()}
                homescreenOpen={modals.homescreenOpen()}
                overviewOpen={chrome.overviewOpen()}
                onCloseOverview={() => chrome.setOverviewOpen(false)}
                sidePanelOpen={chrome.sidePanelOpen()}
                sidePanelExpanded={chrome.sidePanelExpanded()}
                onToggleSidePanelExpanded={chrome.toggleSidePanelExpanded}
                onCloseSidePanel={chrome.closeSidePanel}
                fileRailOpen={chrome.fileRailOpen()}
                setFileRailOpen={chrome.setFileRailOpen}
                onToggleFileRail={chrome.toggleFileRail}
                changesRailOpen={chrome.changesRailOpen()}
                setChangesRailOpen={chrome.setChangesRailOpen}
                onToggleChangesRail={chrome.toggleChangesRail}
                terminalOpen={chrome.terminalOpen()}
                newTerminalRequest={chrome.newTerminalRequest()}
                setTerminalOpen={chrome.setTerminalOpen}
                onOpenTerminal={chrome.openTerminal}
                setFileSearchOpen={fileManager.setFileSearchOpen}
                setFileFindOpen={fileManager.setFileFindOpen}
                setGitSyncLabel={setGitSyncLabel}
                setGitSyncAction={setGitSyncAction}
                setGitSyncMessage={setGitSyncMessage}
                requestDeleteSession={requestDeleteSession}
                onConnectProvider={() => modals.setConnectProviderOpen(true)}
                onManageModels={() => modals.setManageModelsOpen(true)}
                onOpenSshWorkspace={() => modals.setSshModalOpen(true)}
              />
              <AppOverlays
                cwd={memos.cwd()}
                workspaceRoot={memos.workspaceRoot()}
                fileSearchOpen={fileManager.fileSearchOpen()}
                modals={modals}
                archivePending={archive.archivePending()}
                commands={keybindings.paletteCommands()}
                sessions={session.sessions}
                appName={appName()}
                appVersionLabel={appVersionLabel()}
                models={session.models}
                currentModel={session.currentModel}
                hiddenModels={fileManager.hiddenModels()}
                onCloseFileSearch={() => fileManager.setFileSearchOpen(false)}
                onOpenFile={fileManager.openFile}
                onOpenSession={(target) => primaryTabs.openOrActivateSession(target.path)}
                onSelectModel={session.selectModel}
                onError={session.setError}
                onProviderConnected={() => session.refreshModels()}
                onArchiveConfirm={(skipNext) => void archive.handleArchiveConfirm(skipNext)}
                onArchiveCancel={() => archive.setArchivePending(null)}
                onToggleHiddenModel={fileManager.toggleHiddenModel}
              />
              <ConfirmDialog
                open={pendingDelete() !== null}
                title="Delete session?"
                message={`This will move "${pendingDelete()?.title ?? ''}" to the OS trash. You can restore it from there if needed.`}
                confirmLabel="Delete"
                onConfirm={() => void confirmDeleteSession()}
                onCancel={() => setPendingDelete(null)}
              />
            </div>
          )
        }}
      </Show>
      <ExtensionUiOverlay
        activeRootConversationId={activeRootConversationId()}
        dockedConfirmConversationId={resolveDockedConfirmConversationId(
          activeRootConversationId(),
          chrome.sidePanelOpen(),
          chrome.sidePanelExpanded()
        )}
      />
      <Show when={modals.sshModalOpen()}>
        <Loading>
          <SshWorkspaceModal
            onClose={() => modals.setSshModalOpen(false)}
            onOpenRemoteWorkspace={(key) => modals.openRemoteWorkspace(key, session.setError)}
          />
        </Loading>
      </Show>
    </>
  )
}
