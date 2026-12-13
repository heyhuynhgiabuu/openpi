import { createMemo, createSignal, createTrackedEffect, For, lazy, Loading, Show } from 'solid-js'
import type { FileLineComment, NewFileLineComment } from '../../lib/fileLineComments'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { FilesEmptyPane } from './FilesEmptyPane'

const FileTree = lazy(() => import('../git/FileTree').then((m) => ({ default: m.FileTree })))
const FilePreviewPane = lazy(() =>
  import('../FilePreviewPane').then((m) => ({ default: m.FilePreviewPane }))
)

export interface SidePanelFileRailProps {
  cwd: string
  visible: boolean
  selectedPath: string | null
  onFileClick: (relPath: string) => void
  onFileDeleted: (relPath: string, isDir: boolean) => void
  onFileRenamed: (oldPath: string, newPath: string) => void
}

export function SidePanelFileRail(props: SidePanelFileRailProps) {
  const [mounted, setMounted] = createSignal(false)
  const readOnly = createMemo(() => isRemoteWorkspaceKey(props.cwd))

  createTrackedEffect(() => {
    if (props.visible) setMounted(true)
  })

  return (
    <aside class="side-panel-file-rail" aria-label="Workspace files rail" hidden={!props.visible}>
      <div class="side-panel-rail-header">
        <span class="side-panel-rail-title">Workspace</span>
      </div>
      <div class="side-panel-rail-body">
        <Show when={mounted()}>
          <Loading>
            <FileTree
              cwd={props.cwd}
              readOnly={readOnly()}
              active={props.visible}
              selectedPath={props.selectedPath}
              onFileClick={props.onFileClick}
              onFileDeleted={props.onFileDeleted}
              onFileRenamed={props.onFileRenamed}
            />
          </Loading>
        </Show>
      </div>
    </aside>
  )
}

export interface SidePanelFilesViewProps {
  cwd: string
  workspaceName: string
  fileTabs: string[]
  activePreviewTab: string
  activeRealFilePath: string | null
  hasFilesEmptyTab: boolean
  isFilesEmptyActive: boolean
  sidePanelOpen: boolean
  fileSearchOpen: boolean
  fileFindOpen: boolean
  fileRailOpen: boolean
  fileRailVisible: boolean
  onToggleFileRail: () => void
  onRequestFileSearch: () => void
  onFindOpened: () => void
  onAddLineComment: (comment: NewFileLineComment) => void
  isStreaming: boolean
  lineComments: readonly FileLineComment[]
  onSendPrompt: (text: string) => void
  onCloseFileTab: (relPath: string) => void
  onFileClick: (relPath: string) => void
  onFileDeleted: (relPath: string, isDir: boolean) => void
  onFileRenamed: (oldPath: string, newPath: string) => void
}

export function SidePanelFilesView(props: SidePanelFilesViewProps) {
  return (
    <div class="side-panel-split-row">
      <div class="side-panel-split-main">
        <For each={props.fileTabs}>
          {(relPath) => {
            const isActive = createMemo(() => props.activePreviewTab === relPath)
            const isBackground = createMemo(
              () => props.fileSearchOpen || !isActive() || !props.sidePanelOpen
            )
            const isFindOpen = createMemo(
              () => props.sidePanelOpen && isActive() && props.fileFindOpen
            )
            return (
              <div class="preview-tab-panel" hidden={!isActive()}>
                <FilePreviewPane
                  relativePath={relPath}
                  cwd={props.cwd}
                  workspaceName={props.workspaceName}
                  background={isBackground()}
                  findOpen={isFindOpen()}
                  onFindOpened={props.onFindOpened}
                  onAddLineComment={props.onAddLineComment}
                  isStreaming={props.isStreaming}
                  lineComments={props.lineComments}
                  onSendPrompt={props.onSendPrompt}
                  fileRailOpen={props.fileRailOpen}
                  onToggleFileRail={props.onToggleFileRail}
                  onClose={() => props.onCloseFileTab(relPath)}
                />
              </div>
            )
          }}
        </For>

        <Show when={props.hasFilesEmptyTab}>
          <div class="preview-tab-panel" hidden={!props.isFilesEmptyActive}>
            <FilesEmptyPane
              workspaceName={props.workspaceName}
              fileRailOpen={props.fileRailOpen}
              onToggleFileRail={props.onToggleFileRail}
              onRequestFileSearch={props.onRequestFileSearch}
            />
          </div>
        </Show>
      </div>

      <SidePanelFileRail
        cwd={props.cwd}
        visible={props.fileRailVisible}
        selectedPath={props.activeRealFilePath}
        onFileClick={props.onFileClick}
        onFileDeleted={props.onFileDeleted}
        onFileRenamed={props.onFileRenamed}
      />
    </div>
  )
}
