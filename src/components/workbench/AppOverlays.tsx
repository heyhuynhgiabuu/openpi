import { createTrackedEffect, createSignal, lazy, Show, Loading } from 'solid-js'
import { useOverlayRegistration } from '../../lib/overlayState'
import type { ModelInfo } from '../../lib/ipc'
import type { PaletteCommand } from '../CommandPalette'
import type { useAppModals } from '../../app/useAppModals'
import { ArchiveConfirmModal } from '../sidebar/ArchiveConfirmModal'

const CommandPalette = lazy(() =>
  import('../CommandPalette').then((m) => ({ default: m.CommandPalette }))
)
const CustomizationsModal = lazy(() =>
  import('../customizations/CustomizationsModal').then((m) => ({ default: m.CustomizationsModal }))
)
const FileSearchModal = lazy(() =>
  import('../git/FileSearchModal').then((m) => ({ default: m.FileSearchModal }))
)
const ConnectProviderModal = lazy(() =>
  import('../providers/ConnectProviderModal').then((m) => ({ default: m.ConnectProviderModal }))
)
const ManageModelsModal = lazy(() =>
  import('../providers/ManageModelsModal').then((m) => ({ default: m.ManageModelsModal }))
)
const SshWorkspaceModal = lazy(() =>
  import('../remote/SshWorkspaceModal').then((m) => ({ default: m.SshWorkspaceModal }))
)

interface ArchivePending {
  label: string
  paths: string[]
}

interface AppOverlaysProps {
  cwd: string | null
  fileSearchOpen: boolean
  modals: ReturnType<typeof useAppModals>
  archivePending: ArchivePending | null
  commands: PaletteCommand[]
  sessions: Parameters<typeof CommandPalette>[0]['sessions']
  appName: string
  appVersionLabel: string | null
  models: ModelInfo[]
  currentModel: ModelInfo | null
  hiddenModels: Set<string>
  onCloseFileSearch: () => void
  onOpenFile: (path: string) => void
  onOpenSession: Parameters<typeof CommandPalette>[0]['onOpenSession']
  onSelectModel: (model: ModelInfo) => void
  onError: (error: string | null) => void
  onProviderConnected: () => void
  onArchiveConfirm: (skipNext: boolean) => void
  onArchiveCancel: () => void
  onToggleHiddenModel: (key: string) => void
}

export function AppOverlays(props: AppOverlaysProps) {
  useOverlayRegistration(
    () =>
      props.fileSearchOpen ||
      props.modals.commandPaletteOpen() ||
      props.modals.customizationsOpen() ||
      props.modals.connectProviderOpen() ||
      props.modals.manageModelsOpen() ||
      props.modals.sshModalOpen() ||
      props.archivePending !== null
  )
  const [customizationsMounted, setCustomizationsMounted] = createSignal(false)
  createTrackedEffect(() => {
    if (props.modals.customizationsOpen()) setCustomizationsMounted(true)
  })

  return (
    <>
      <Show when={props.fileSearchOpen}>
        <Loading>
          <FileSearchModal
            cwd={props.cwd}
            onClose={props.onCloseFileSearch}
            onFileClick={props.onOpenFile}
          />
        </Loading>
      </Show>

      <Show when={props.modals.commandPaletteOpen()}>
        <Loading>
          <CommandPalette
            cwd={props.cwd}
            commands={props.commands}
            sessions={props.sessions}
            onClose={() => props.modals.setCommandPaletteOpen(false)}
            onOpenFile={props.onOpenFile}
            onOpenSession={props.onOpenSession}
          />
        </Loading>
      </Show>

      <Show when={customizationsMounted()}>
        <Loading>
          <CustomizationsModal
            open={props.modals.customizationsOpen()}
            appName={props.appName}
            appVersionLabel={props.appVersionLabel}
            models={props.models}
            currentModel={props.currentModel}
            onSelectModel={props.onSelectModel}
            onClose={() => props.modals.setCustomizationsOpen(false)}
            onError={props.onError}
            cwd={props.cwd}
            initialTab={props.modals.customizationsInitialTab()}
          />
        </Loading>
      </Show>

      <Show when={props.modals.connectProviderOpen()}>
        <Loading>
          <ConnectProviderModal
            onClose={() => props.modals.setConnectProviderOpen(false)}
            onConnected={props.onProviderConnected}
          />
        </Loading>
      </Show>

      <Show when={props.archivePending}>
        {(getPending) => (
          <ArchiveConfirmModal
            workspaceName={getPending().label}
            sessionCount={getPending().paths.length}
            onConfirm={props.onArchiveConfirm}
            onCancel={props.onArchiveCancel}
          />
        )}
      </Show>

      <Show when={props.modals.manageModelsOpen()}>
        <Loading>
          <ManageModelsModal
            models={props.models}
            hiddenModels={props.hiddenModels}
            onToggle={props.onToggleHiddenModel}
            onClose={() => props.modals.setManageModelsOpen(false)}
            onConnectProvider={props.modals.connectProviderFromModels}
          />
        </Loading>
      </Show>

      <Show when={props.modals.sshModalOpen()}>
        <Loading>
          <SshWorkspaceModal
            onClose={() => props.modals.setSshModalOpen(false)}
            onOpenRemoteWorkspace={(key) => props.modals.openRemoteWorkspace(key, props.onError)}
          />
        </Loading>
      </Show>
    </>
  )
}
