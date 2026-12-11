import { createMemo, createSignal, Show } from 'solid-js'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ExtensionUiOverlay } from './components/ExtensionUiOverlay'
import { RefsPickerPanel } from './components/git/RefsPickerPanel'
import { ToolShimmerPane } from './components/ToolShimmerPane'
import { TopBar } from './components/TopBar'
import { Welcome } from './components/Welcome'
import { AppOverlays } from './components/workbench/AppOverlays'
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
import { createSidePanelToggles, useWorkbenchChrome } from './app/useWorkbenchChrome'
import { useWorkbenchContextBridge } from './app/useWorkbenchContextBridge'
import { DEFAULT_DISPLAY_PREFERENCES, type DisplayPreferences } from './lib/displayPreferences'
import type { AppInfo, GitSyncAction, SessionListItem } from './lib/ipc'
import type { KeybindingOverrides } from './lib/keybindings'
import { isRemoteWorkspaceKey } from './lib/workspaceLocation'

export default function App() {
  const session = useOpenPiSession()
  const agentReview = useAgentReviewChanges()

  const [customizationsOpen, setCustomizationsOpen] = createSignal(false)
  const [customizationsInitialTab, setCustomizationsInitialTab] = createSignal<
    import('./components/customizations/CustomizationsModal').ActiveTab | undefined
  >(undefined)
  const chrome = useWorkbenchChrome()
  const [scrollToMessageId, setScrollToMessageId] = createSignal<string | null>(null)
  // ConversationPane strips the `:` suffix; the nonce makes a repeat jump re-fire.
  const navigateToMessage = (entryId: string) => setScrollToMessageId(`${entryId}:${Date.now()}`)
  const [homescreenOpen, setHomescreenOpen] = createSignal(false)

  const layout = useWorkbenchLayout()
  const fileManager = useAppFileManager({
    cwd: () => session.selectedWorkspacePath ?? '',
    input: () => session.input,
    send: (prefix) => void session.send(prefix),
    onTabActivated: chrome.openSidePanel,
    onLastTabClosed: chrome.closeSidePanel,
  })
  const { toggleSidePanel, toggleChangesPanel } = createSidePanelToggles(chrome, fileManager)

  const { pendingDelete, setPendingDelete, requestDeleteSession, confirmDeleteSession } =
    useHomescreenDelete(session)
  const [gitSyncLabel, setGitSyncLabel] = createSignal<string>('')
  let toggleRefsRef: (() => void) | undefined
  const [_gitSyncAction, setGitSyncAction] = createSignal<GitSyncAction | null>(null)
  const [_gitSyncMessage, setGitSyncMessage] = createSignal<string | null>(null)
  const [commandPaletteOpen, setCommandPaletteOpen] = createSignal(false)
  const [connectProviderOpen, setConnectProviderOpen] = createSignal(false)
  const [manageModelsOpen, setManageModelsOpen] = createSignal(false)
  const [sshModalOpen, setSshModalOpen] = createSignal(false)
  const archive = useAppArchive()
  const [displayPreferences, setDisplayPreferences] = createSignal<DisplayPreferences>({
    ...DEFAULT_DISPLAY_PREFERENCES,
  })
  const [customKeybindings, setCustomKeybindings] = createSignal<KeybindingOverrides>({})
  let triggerRename: (() => void) | undefined
  const keybindings = useAppKeybindings({
    customKeybindings,
    setCommandPaletteOpen,
    setTerminalOpen: chrome.setTerminalOpen,
    setNewTerminalRequest: chrome.setNewTerminalRequest,
    isSidePanelOpen: chrome.sidePanelOpen,
    onToggleSidePanel: toggleSidePanel,
    onToggleChangesPanel: toggleChangesPanel,
    toggleOverviewPanel: chrome.toggleOverview,
    setFileSearchOpen: fileManager.setFileSearchOpen,
    setFileFindOpen: fileManager.setFileFindOpen,
    setCustomizationsOpen,
    toggleSidebar: () => setHomescreenOpen((prev) => !prev),
    openFiles: fileManager.openFiles,
    activeFileIdx: fileManager.activeFileIdx,
    closeFile: fileManager.closeFile,
    // TopBar registers its rename starter after this runs; read it when the shortcut fires.
    triggerRename: () => triggerRename?.(),
    isStreaming: () => session.isStreaming,
    createNewSession: (mode, baseBranch) => session.createNewSession(mode, baseBranch),
    openWorkspace: () => session.openWorkspace(),
    openSshWorkspace: () => setSshModalOpen(true),
  })
  const [appInfo, setAppInfo] = createSignal<AppInfo | null>(null)
  const appPrefs = useAppPrefs({ setAppInfo, setDisplayPreferences, setCustomKeybindings })
  const appName = createMemo(() => appInfo()?.name ?? 'OpenPi')
  const appVersionLabel = createMemo(() => {
    const info = appInfo()
    return info ? `v${info.version}${info.releaseChannel ? ` · ${info.releaseChannel}` : ''}` : null
  })

  useWorkbenchContextBridge(fileManager, session, chrome.sidePanelOpen)
  registerAppGlobalListeners({
    session,
    archive,
    appPrefs,
    keybindings,
    setHiddenModels: fileManager.setHiddenModels,
    setFileFindOpen: fileManager.setFileFindOpen,
    setHomescreenOpen,
    setCustomizationsOpen,
    setCustomizationsInitialTab,
  })

  return (
    <Show
      when={session.ready}
      fallback={
        <Welcome
          appName={appName()}
          appVersionLabel={appVersionLabel()}
          onOpen={session.openWorkspace}
          error={session.error}
        />
      }
    >
      {(getReady) => {
        const memos = createAppSessionMemos(session, getReady)
        const cwd = memos.cwd
        const activeSessionPath = memos.activeSessionPath

        const visibleModels = () =>
          session.models.filter((m) => !fileManager.hiddenModels().has(`${m.provider}/${m.id}`))

        const gitUpstream = createMemo(() => gitSyncLabel() || null)
        const gitChangeCount = createMemo(() =>
          session.gitStats
            ? (session.gitStats.changed ?? 0) + (session.gitStats.untracked ?? 0) || null
            : null
        )
        const onNewWorktreeSession = createMemo(() =>
          !isRemoteWorkspaceKey(memos.cwd())
            ? () => void session.createNewSession('worktree').catch(() => undefined)
            : undefined
        )
        const isPinnedSession = createMemo(() => {
          const p = activeSessionPath()
          return p ? archive.pinnedSessions().has(p) : false
        })
        const togglePinActive = () => {
          const p = activeSessionPath()
          if (p) archive.togglePinSession(p)
        }
        const archiveActive = () => {
          const p = activeSessionPath()
          if (p) void archive.handleArchiveSession(p)
        }
        return (
          <div class={`app-shell${memos.conversationStreaming() ? ' agent-streaming' : ''}`}>
            <RefsPickerPanel
              cwd={cwd()}
              registerToggle={(fn) => {
                toggleRefsRef = fn
              }}
            />
            <TopBar
              workspaceName={memos.workspaceName()}
              worktreeBranch={memos.worktreeBranch()}
              gitBranch={session.gitBranch}
              gitStats={session.gitStats}
              gitUpstream={gitUpstream()}
              gitChangeCount={gitChangeCount()}
              onBranchClick={() => toggleRefsRef?.()}
              sessionName={memos.displayName()}
              isStreaming={memos.conversationStreaming()}
              awaitingPrompt={session.awaitingPrompt}
              onRenameSession={session.setSessionName}
              onOpenWorkspace={session.openWorkspace}
              onOpenSettings={() => setCustomizationsOpen(true)}
              startRenameRef={(fn) => {
                triggerRename = fn
              }}
              models={session.models}
              currentModel={session.currentModel}
              onSelectModel={session.selectModel}
              // ── Session tabs ──
              sessions={session.sessions}
              activeSessionPath={activeSessionPath()}
              onSelectSession={(path: string) =>
                void session.openExistingSession({ path } as SessionListItem)
              }
              onNewSession={() => void session.createNewSession().catch(() => undefined)}
              onNewWorktreeSession={onNewWorktreeSession()}
              onToggleHomescreen={() => setHomescreenOpen((v) => !v)}
              workspacePath={cwd()}
              isPinnedSession={isPinnedSession()}
              onTogglePinSession={togglePinActive}
              onArchiveSession={archiveActive}
              terminalOpen={chrome.terminalOpen()}
              onToggleTerminal={chrome.toggleTerminal}
              overviewOpen={chrome.overviewOpen()}
              onToggleOverview={chrome.toggleOverview}
              rightPanelOpen={chrome.sidePanelOpen()}
              onToggleRightPanel={toggleSidePanel}
            />

            <WorkbenchLayout
              session={session}
              fm={fileManager}
              agentReview={agentReview}
              layout={layout}
              memos={memos}
              displayPreferences={displayPreferences()}
              scrollToMessageId={scrollToMessageId()}
              navigateToMessage={navigateToMessage}
              visibleModels={visibleModels}
              homescreenOpen={homescreenOpen()}
              setHomescreenOpen={setHomescreenOpen}
              overviewOpen={chrome.overviewOpen()}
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
              onConnectProvider={() => setConnectProviderOpen(true)}
              onManageModels={() => setManageModelsOpen(true)}
              onOpenSshWorkspace={() => setSshModalOpen(true)}
            />
            <ToolShimmerPane />
            <AppOverlays
              cwd={cwd()}
              fileSearchOpen={fileManager.fileSearchOpen()}
              commandPaletteOpen={commandPaletteOpen()}
              customizationsOpen={customizationsOpen()}
              customizationsInitialTab={customizationsInitialTab()}
              connectProviderOpen={connectProviderOpen()}
              manageModelsOpen={manageModelsOpen()}
              sshModalOpen={sshModalOpen()}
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
              onCloseCommandPalette={() => setCommandPaletteOpen(false)}
              onOpenSession={session.openExistingSession}
              onCloseCustomizations={() => setCustomizationsOpen(false)}
              onSelectModel={session.selectModel}
              onError={session.setError}
              onCloseConnectProvider={() => setConnectProviderOpen(false)}
              onProviderConnected={() => session.refreshModels()}
              onArchiveConfirm={(skipNext) => void archive.handleArchiveConfirm(skipNext)}
              onArchiveCancel={() => archive.setArchivePending(null)}
              onToggleHiddenModel={fileManager.toggleHiddenModel}
              onCloseManageModels={() => setManageModelsOpen(false)}
              onConnectProviderFromModels={() => {
                setManageModelsOpen(false)
                setConnectProviderOpen(true)
              }}
              onCloseSshModal={() => setSshModalOpen(false)}
              onOpenRemoteWorkspace={(workspaceKey) => {
                setHomescreenOpen(false)
                void window.openpi
                  .newSession(workspaceKey)
                  .catch((err) =>
                    session.setError(err instanceof Error ? err.message : String(err))
                  )
              }}
            />
            <ExtensionUiOverlay />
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
  )
}
