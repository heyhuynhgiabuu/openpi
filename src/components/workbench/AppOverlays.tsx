import { createTrackedEffect, createSignal, lazy, Show, Loading } from 'solid-js'
import { useOverlayRegistration } from '../../lib/overlayState'
import type { ModelInfo } from '../../lib/ipc'
import type { PaletteCommand } from '../CommandPalette'
import type { ActiveTab } from '../customizations/CustomizationsModal'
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
  commandPaletteOpen: boolean
  customizationsOpen: boolean
  customizationsInitialTab?: ActiveTab
  connectProviderOpen: boolean
  manageModelsOpen: boolean
  sshModalOpen: boolean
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
  onCloseCommandPalette: () => void
  onOpenSession: Parameters<typeof CommandPalette>[0]['onOpenSession']
  onCloseCustomizations: () => void
  onSelectModel: (model: ModelInfo) => void
  onError: (error: string | null) => void
  onCloseConnectProvider: () => void
  onProviderConnected: () => void
  onArchiveConfirm: (skipNext: boolean) => void
  onArchiveCancel: () => void
  onToggleHiddenModel: (key: string) => void
  onCloseManageModels: () => void
  onConnectProviderFromModels: () => void
  onCloseSshModal: () => void
  onOpenRemoteWorkspace: (workspaceKey: string) => void
}

export function AppOverlays(props: AppOverlaysProps) {
  useOverlayRegistration(
    () =>
      props.fileSearchOpen ||
      props.commandPaletteOpen ||
      props.customizationsOpen ||
      props.connectProviderOpen ||
      props.manageModelsOpen ||
      props.sshModalOpen ||
      props.archivePending !== null
  )
  const [customizationsMounted, setCustomizationsMounted] = createSignal(false)
  createTrackedEffect(() => {
    if (props.customizationsOpen) setCustomizationsMounted(true)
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

      <Show when={props.commandPaletteOpen}>
        <Loading>
          <CommandPalette
            cwd={props.cwd}
            commands={props.commands}
            sessions={props.sessions}
            onClose={props.onCloseCommandPalette}
            onOpenFile={props.onOpenFile}
            onOpenSession={props.onOpenSession}
          />
        </Loading>
      </Show>

      <Show when={customizationsMounted()}>
        <Loading>
          <CustomizationsModal
            open={props.customizationsOpen}
            appName={props.appName}
            appVersionLabel={props.appVersionLabel}
            models={props.models}
            currentModel={props.currentModel}
            onSelectModel={props.onSelectModel}
            onClose={props.onCloseCustomizations}
            onError={props.onError}
            cwd={props.cwd}
            initialTab={props.customizationsInitialTab}
          />
        </Loading>
      </Show>

      <Show when={props.connectProviderOpen}>
        <Loading>
          <ConnectProviderModal
            onClose={props.onCloseConnectProvider}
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

      <Show when={props.manageModelsOpen}>
        <Loading>
          <ManageModelsModal
            models={props.models}
            hiddenModels={props.hiddenModels}
            onToggle={props.onToggleHiddenModel}
            onClose={props.onCloseManageModels}
            onConnectProvider={props.onConnectProviderFromModels}
          />
        </Loading>
      </Show>

      <Show when={props.sshModalOpen}>
        <Loading>
          <SshWorkspaceModal
            onClose={props.onCloseSshModal}
            onOpenRemoteWorkspace={props.onOpenRemoteWorkspace}
          />
        </Loading>
      </Show>
    </>
  )
}
