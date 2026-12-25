import { createMemo, createSignal, lazy, Loading, Show } from 'solid-js'
import { createAppSessionMemos } from './app/appSessionMemos'
import { registerAppGlobalListeners } from './app/appGlobalListeners'
import { createTopBarDerived } from './app/topBarDerived'
import { useAppModals } from './app/useAppModals'
import { useHomescreenDelete } from './app/useHomescreenDelete'
import { useSidebarChrome } from './app/useSidebarChrome'
import { createSidePanelToggles, useWorkbenchChrome } from './app/useWorkbenchChrome'
import { useWorkbenchContextBridge } from './app/useWorkbenchContextBridge'
import { ExtensionUiOverlay } from './components/ExtensionUiOverlay'
import { Welcome } from './components/Welcome'
import { DesktopShell } from './components/workbench/DesktopShell'
import { useAgentReviewChanges } from './hooks/useAgentReviewChanges'
import { useAppArchive } from './hooks/useAppArchive'
import { useAppFileManager } from './hooks/useAppFileManager'
import { useAppKeybindings } from './hooks/useAppKeybindings'
import { useAppPrefs } from './hooks/useAppPrefs'
import { useAttentionCount } from './hooks/useAttentionCount'
import { useMediaQuery } from './hooks/useMediaQuery'
import { useOpenPiSession } from './hooks/useOpenPiSession'
import { useSessionActivity } from './hooks/useSessionActivity'
import { useWorkbenchLayout } from './hooks/useWorkbenchLayout'
import { parseDurableConversationId } from './lib/conversationViewAdapter'
import { runtimeCapabilities } from './lib/daemon/runtimeCapabilities'
import { DEFAULT_DISPLAY_PREFERENCES, type DisplayPreferences } from './lib/displayPreferences'
import { type MobileSurface, resolveExtensionOverlayPartition } from './lib/extensionUiStore'
import type { AppInfo } from './lib/ipc'
import type { KeybindingOverrides } from './lib/keybindings'

const MobileShell = lazy(() =>
  import('./components/mobile/MobileShell').then((m) => ({ default: m.MobileShell }))
)
const SshWorkspaceModal = lazy(() =>
  import('./components/remote/SshWorkspaceModal').then((m) => ({ default: m.SshWorkspaceModal }))
)

const MOBILE_MEDIA_QUERY = '(max-width: 768px)'

export default function App() {
  const isMobile = useMediaQuery(MOBILE_MEDIA_QUERY)
  const [mobileSurface, setMobileSurface] = createSignal<MobileSurface>('inbox')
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
    send: (prefix, images) => session.send(prefix, images),
    sessionKey: () => session.ready?.sessionFile ?? null,
    onTabActivated: chrome.openSidePanel,
    onLastTabClosed: chrome.closeSidePanel,
  })
  const { toggleSidePanel, toggleChangesPanel } = createSidePanelToggles(chrome, fileManager)
  const { pendingDelete, setPendingDelete, requestDeleteSession, confirmDeleteSession } =
    useHomescreenDelete(session)
  const [gitSyncLabel, setGitSyncLabel] = createSignal<string>('')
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
    session.ready && (!modals.homescreenOpen() || isMobile())
      ? parseDurableConversationId(session.ready.sessionFile)
      : null
  )
  const overlayPartition = createMemo(() =>
    resolveExtensionOverlayPartition({
      isMobile: isMobile() && session.ready !== null,
      mobileSurface: mobileSurface(),
      activeRootConversationId: activeRootConversationId(),
      sidePanelOpen: chrome.sidePanelOpen(),
      sidePanelExpanded: chrome.sidePanelExpanded(),
    })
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
          return (
            <Show
              when={!isMobile()}
              fallback={
                <Loading>
                  <MobileShell
                    surface={mobileSurface()}
                    onSurfaceChange={setMobileSurface}
                    session={session}
                    fm={fileManager}
                    agentReview={agentReview}
                    memos={memos}
                    topBar={topBar}
                    archive={archive}
                    modals={modals}
                    activity={activity}
                    displayPreferences={displayPreferences()}
                    appName={appName()}
                    appVersionLabel={appVersionLabel()}
                    pendingDelete={pendingDelete()}
                    onCancelDelete={() => setPendingDelete(null)}
                    onConfirmDelete={() => void confirmDeleteSession()}
                    requestDeleteSession={requestDeleteSession}
                  />
                </Loading>
              }
            >
              <DesktopShell
                session={session}
                fm={fileManager}
                agentReview={agentReview}
                layout={layout}
                memos={memos}
                topBar={topBar}
                modals={modals}
                chrome={chrome}
                sidebar={sidebar}
                archive={archive}
                keybindings={keybindings}
                displayPreferences={displayPreferences()}
                scrollToMessageId={scrollToMessageId()}
                navigateToMessage={navigateToMessage}
                attentionCount={attentionCount()}
                appName={appName()}
                appVersionLabel={appVersionLabel()}
                pendingDelete={pendingDelete()}
                onCancelDelete={() => setPendingDelete(null)}
                onConfirmDelete={() => void confirmDeleteSession()}
                requestDeleteSession={requestDeleteSession}
                toggleSidePanel={toggleSidePanel}
                setGitSyncLabel={setGitSyncLabel}
                onRegisterRenameTrigger={(fn) => {
                  triggerRename = fn
                }}
              />
            </Show>
          )
        }}
      </Show>
      <ExtensionUiOverlay
        activeRootConversationId={overlayPartition().activeRootConversationId}
        dockedConfirmConversationId={overlayPartition().dockedConfirmConversationId}
        suppressAllConfirmGates={overlayPartition().suppressAllConfirmGates}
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
