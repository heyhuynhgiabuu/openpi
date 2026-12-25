import { createSignal, lazy, Loading, Match, onSettled, Show, Switch } from 'solid-js'
import type { AppSessionMemos } from '../../app/appSessionMemos'
import type { createTopBarDerived } from '../../app/topBarDerived'
import type { useAppModals } from '../../app/useAppModals'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { useAppArchive } from '../../hooks/useAppArchive'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import { useFileContentCache } from '../../hooks/useFileContentCache'
import { useNotifications } from '../../hooks/useNotifications'
import type { useOpenPiSession } from '../../hooks/useOpenPiSession'
import { useVisualViewport } from '../../hooks/useVisualViewport'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { MobileSurface } from '../../lib/extensionUiStore'
import type { ActivityEntry, SessionListItem } from '../../lib/ipc'
import { ConfirmDialog } from '../ConfirmDialog'
import { ArchiveConfirmModal } from '../sidebar/ArchiveConfirmModal'
import { MobileDiffReview } from './MobileDiffReview'
import { MobileInbox } from './MobileInbox'
import { MobileLiveRun } from './MobileLiveRun'
import { MobilePreviewLogs } from './MobilePreviewLogs'
import { MobileSettingsSheet } from './MobileSettingsSheet'

const ConnectProviderModal = lazy(() =>
  import('../providers/ConnectProviderModal').then((m) => ({ default: m.ConnectProviderModal }))
)
const ManageModelsModal = lazy(() =>
  import('../providers/ManageModelsModal').then((m) => ({ default: m.ManageModelsModal }))
)

type Session = ReturnType<typeof useOpenPiSession>
type Fm = ReturnType<typeof useAppFileManager>
type AgentReview = ReturnType<typeof useAgentReviewChanges>
type Archive = ReturnType<typeof useAppArchive>
type Modals = ReturnType<typeof useAppModals>
type TopBarDerived = ReturnType<typeof createTopBarDerived>

export interface MobileShellProps {
  surface: MobileSurface
  onSurfaceChange: (surface: MobileSurface) => void
  session: Session
  fm: Fm
  agentReview: AgentReview
  memos: AppSessionMemos
  topBar: TopBarDerived
  archive: Archive
  modals: Modals
  activity: () => ActivityEntry[]
  displayPreferences: DisplayPreferences
  appName: string
  appVersionLabel: string | null
  pendingDelete: Pick<SessionListItem, 'path' | 'title'> | null
  onCancelDelete: () => void
  onConfirmDelete: () => void
  requestDeleteSession: (session: Pick<SessionListItem, 'path' | 'title'>) => void
}

/** Dedicated 390px-first mobile companion shell rendered exclusively at `<= 768px`. */
export function MobileShell(props: MobileShellProps) {
  useVisualViewport()
  const notifications = useNotifications()
  const fileCache = useFileContentCache()
  const [settingsOpen, setSettingsOpen] = createSignal(false)
  const [diffInitialPath, setDiffInitialPath] = createSignal<string | null>(null)
  const [selectedArtifactId, setSelectedArtifactId] = createSignal<string | null>(null)
  const { primaryTabs } = props.topBar

  onSettled(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined
    if (!sw?.addEventListener) return
    const onSwMessage = (event: MessageEvent) => {
      const data: unknown = event.data
      if (data && typeof data === 'object' && 'type' in data && data.type === 'coca:push-click') {
        setSettingsOpen(false)
        props.onSurfaceChange('inbox')
      }
    }
    sw.addEventListener('message', onSwMessage)
    return () => sw.removeEventListener('message', onSwMessage)
  })

  const openSession = (path: string) => {
    primaryTabs.openOrActivateSession(path)
    props.onSurfaceChange('run')
  }

  const createSession = () => {
    primaryTabs.createSession()
    props.onSurfaceChange('run')
  }

  const createWorktree = () => {
    const fn = props.topBar.onNewWorktreeSession()
    if (!fn) return
    fn()
    props.onSurfaceChange('run')
  }

  const openDiff = (filePath?: string) => {
    setDiffInitialPath(filePath ?? null)
    props.onSurfaceChange('diff')
  }

  const openPreview = (artifactId?: string) => {
    setSelectedArtifactId(artifactId ?? null)
    props.onSurfaceChange('preview')
  }

  return (
    <div
      class={`mobile-shell${props.memos.conversationStreaming() ? ' agent-streaming' : ''}`}
      data-mobile-shell="true"
    >
      <Switch>
        <Match when={props.surface === 'inbox'}>
          <MobileInbox
            appName={props.appName}
            sessions={props.session.sessions}
            activity={props.activity()}
            notifications={notifications}
            pinnedSessions={props.archive.pinnedSessions()}
            activeSessionPath={props.memos.activeSessionPath()}
            activeStreaming={props.memos.conversationStreaming()}
            activeReviewChangeCount={props.agentReview.changes.length}
            onRefresh={async () => {
              await Promise.all([props.session.refreshSessions(), notifications.refresh()])
            }}
            onOpenSession={openSession}
            onNewSession={createSession}
            onNewWorktreeSession={props.topBar.onNewWorktreeSession() ? createWorktree : undefined}
            onTogglePin={props.archive.togglePinSession}
            onArchiveSession={(target) =>
              props.archive.handleArchiveGroup(target.workspaceName || target.cwd, [target.path])
            }
            onDeleteSession={props.requestDeleteSession}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </Match>

        <Match when={props.surface === 'run'}>
          <MobileLiveRun
            session={props.session}
            fm={props.fm}
            agentReview={props.agentReview}
            memos={props.memos}
            displayPreferences={props.displayPreferences}
            visibleModels={props.topBar.visibleModels}
            isPinned={props.topBar.isPinnedSession()}
            onBack={() => props.onSurfaceChange('inbox')}
            onOpenDiff={openDiff}
            onOpenPreview={() => openPreview()}
            onOpenSession={openSession}
            onNewSession={createSession}
            onNewWorktreeSession={props.topBar.onNewWorktreeSession() ? createWorktree : undefined}
            onTogglePin={props.topBar.togglePinActive}
            onArchive={props.topBar.archiveActive}
            onOpenSettings={() => setSettingsOpen(true)}
            onConnectProvider={() => props.modals.setConnectProviderOpen(true)}
            onManageModels={() => props.modals.setManageModelsOpen(true)}
          />
        </Match>

        <Match when={props.surface === 'diff'}>
          <MobileDiffReview
            cwd={props.memos.cwd()}
            agentReview={props.agentReview}
            initialPath={diffInitialPath()}
            comments={props.fm.lineComments()}
            onAddComment={props.fm.addLineComment}
            onRemoveComment={props.fm.removeLineComment}
            fileContentFor={fileCache.fileContentFor}
            ensureFileContent={fileCache.ensureFileContent}
            onBack={() => props.onSurfaceChange('run')}
          />
        </Match>

        <Match when={props.surface === 'preview'}>
          <MobilePreviewLogs
            cwd={props.memos.cwd()}
            messages={props.memos.conversationMessages()}
            initialArtifactId={selectedArtifactId()}
            onBack={() => props.onSurfaceChange('run')}
          />
        </Match>
      </Switch>

      <MobileSettingsSheet
        open={settingsOpen()}
        onClose={() => setSettingsOpen(false)}
        sessionKey={props.memos.activeSessionPath()}
        cwd={props.memos.cwd()}
        appVersionLabel={props.appVersionLabel}
      />

      <Show when={props.archive.archivePending()}>
        {(getPending) => (
          <ArchiveConfirmModal
            workspaceName={getPending().label}
            sessionCount={getPending().paths.length}
            onConfirm={(skipNext) => void props.archive.handleArchiveConfirm(skipNext)}
            onCancel={() => props.archive.setArchivePending(null)}
          />
        )}
      </Show>

      <Show when={props.modals.connectProviderOpen()}>
        <Loading>
          <ConnectProviderModal
            onClose={() => props.modals.setConnectProviderOpen(false)}
            onConnected={() => props.session.refreshModels()}
          />
        </Loading>
      </Show>

      <Show when={props.modals.manageModelsOpen()}>
        <Loading>
          <ManageModelsModal
            models={props.session.models}
            hiddenModels={props.fm.hiddenModels()}
            onToggle={props.fm.toggleHiddenModel}
            onClose={() => props.modals.setManageModelsOpen(false)}
            onConnectProvider={props.modals.connectProviderFromModels}
          />
        </Loading>
      </Show>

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
