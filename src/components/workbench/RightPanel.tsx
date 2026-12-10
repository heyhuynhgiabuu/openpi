/**
 * RightPanel — source control + file tree tabs.
 */
import { createSignal, lazy, Show, Loading } from 'solid-js'
import type { GitChangedFile, GitFileDiff, GitSyncAction } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'

const FileTree = lazy(() => import('../git/FileTree').then((m) => ({ default: m.FileTree })))
const GitPanel = lazy(() => import('../git/GitPanel').then((m) => ({ default: m.GitPanel })))

interface Props {
  visible: boolean
  cwd: string
  width: number
  onResize: (delta: number) => void
  changeCount: number | null
  onDiffOpen: (diff: GitFileDiff, files: GitChangedFile[], index: number) => void
  onCommitFileClick?: (commitHash: string, filePath: string, allFilePaths: string[]) => void
  onFileClick: (relPath: string) => void
  onFileDeleted: (relPath: string, isDir: boolean) => void
  onFileRenamed: (oldPath: string, newPath: string) => void
  onSyncLabelChange?: (label: string) => void
  onSyncActionChange?: (action: GitSyncAction | null) => void
  onSyncMessageChange?: (message: string | null) => void
  onOpenHistory?: () => void
}

export function RightPanel(props: Props) {
  const [sidebarTab, setSidebarTab] = createSignal<'changes' | 'files'>('files')

  return (
    <div class="rp-container" style={{ width: `${props.width}px` }}>
      <Show when={props.visible}>
        <div class="rp-sidebar-tabs">
          <button
            type="button"
            class={`rp-sidebar-tab${sidebarTab() === 'changes' ? ' is-active' : ''}`}
            onClick={() => setSidebarTab('changes')}
          >
            <Show when={props.changeCount && props.changeCount > 0} fallback="Changes">
              <span class="rp-badge">{props.changeCount}</span>
              {' Changes'}
            </Show>
          </button>
          <button
            type="button"
            class={`rp-sidebar-tab${sidebarTab() === 'files' ? ' is-active' : ''}`}
            onClick={() => setSidebarTab('files')}
          >
            Files
          </button>
        </div>

        <div class="rp-sidebar-content">
          <Show when={sidebarTab() === 'changes'}>
            <Show
              when={!isRemoteWorkspaceKey(props.cwd)}
              fallback={
                <div class="p-4 text-xs opacity-75">
                  Remote SSH workspace — Git source control is not yet available (coming in Phase
                  9.3). Switch to Files to browse remote files, or use the integrated SSH terminal.
                </div>
              }
            >
              <Loading>
                <GitPanel
                  cwd={props.cwd}
                  activeTab="changes"
                  hideHeader
                  side="right"
                  style={{ height: '100%', width: '100%', border: '0' }}
                  onDiffOpen={props.onDiffOpen}
                  onCommitFileClick={props.onCommitFileClick}
                  onSyncLabelChange={props.onSyncLabelChange}
                  onSyncActionChange={props.onSyncActionChange}
                  onSyncMessageChange={props.onSyncMessageChange}
                  onOpenHistory={props.onOpenHistory}
                />
              </Loading>
            </Show>
          </Show>

          <Show when={sidebarTab() === 'files'}>
            <Loading>
              <FileTree
                cwd={props.cwd}
                readOnly={isRemoteWorkspaceKey(props.cwd)}
                onFileClick={(path) => props.onFileClick(path)}
                onFileDeleted={props.onFileDeleted}
                onFileRenamed={props.onFileRenamed}
              />
            </Loading>
          </Show>
        </div>
      </Show>
    </div>
  )
}
