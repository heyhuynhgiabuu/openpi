/**
 * RightPanel — unified right surface with Overview, Changes, and Files tabs.
 * Tabs are lazy-mounted on first visit and kept mounted/hidden so drafts and
 * expanded tree state survive tab switches.
 */
import { createSignal, createTrackedEffect, lazy, Loading, Show } from 'solid-js'
import type { GitChangedFile, GitFileDiff, GitSyncAction, OpenPiSubagentNode } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { RightPanelOverview } from './RightPanelOverview'

const FileTree = lazy(() => import('../git/FileTree').then((m) => ({ default: m.FileTree })))
const GitPanel = lazy(() => import('../git/GitPanel').then((m) => ({ default: m.GitPanel })))

export type RightPanelTab = 'overview' | 'changes' | 'files'

interface Props {
  visible: boolean
  cwd: string
  width: number
  activeTab: RightPanelTab
  onActiveTabChange: (tab: RightPanelTab) => void
  onResize: (delta: number) => void
  changeCount: number | null
  reviewChangeCount: number
  subagents: readonly OpenPiSubagentNode[]
  onOpenReview: () => void
  onOpenFileSearch: () => void
  onOpenTerminal?: () => void
  onOpenSideQuestion?: () => void
  onOpenSubagent: (childConversationId: number) => void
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
  const [changesMounted, setChangesMounted] = createSignal(false)
  const [filesMounted, setFilesMounted] = createSignal(false)

  createTrackedEffect(() => {
    if (props.activeTab === 'changes') setChangesMounted(true)
    if (props.activeTab === 'files') setFilesMounted(true)
  })

  return (
    <div class="rp-container" style={{ width: `${props.width}px` }}>
      <Show when={props.visible}>
        <div class="rp-sidebar-tabs" role="tablist" aria-label="Right panel views">
          <button
            type="button"
            role="tab"
            aria-selected={props.activeTab === 'overview' ? 'true' : 'false'}
            class={`rp-sidebar-tab${props.activeTab === 'overview' ? ' is-active' : ''}`}
            onClick={() => props.onActiveTabChange('overview')}
          >
            Overview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.activeTab === 'changes' ? 'true' : 'false'}
            class={`rp-sidebar-tab${props.activeTab === 'changes' ? ' is-active' : ''}`}
            onClick={() => props.onActiveTabChange('changes')}
          >
            <Show when={props.changeCount && props.changeCount > 0} fallback="Changes">
              <span class="rp-badge">{props.changeCount}</span>
              {' Changes'}
            </Show>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.activeTab === 'files' ? 'true' : 'false'}
            class={`rp-sidebar-tab${props.activeTab === 'files' ? ' is-active' : ''}`}
            onClick={() => props.onActiveTabChange('files')}
          >
            Files
          </button>
        </div>

        <div class="rp-sidebar-content">
          <div class="rp-tab-panel" hidden={props.activeTab !== 'overview'}>
            <RightPanelOverview
              changeCount={props.changeCount}
              reviewChangeCount={props.reviewChangeCount}
              subagents={props.subagents}
              onOpenReview={props.onOpenReview}
              onOpenFiles={() => props.onActiveTabChange('files')}
              onOpenChanges={() => props.onActiveTabChange('changes')}
              onOpenHistory={() => props.onOpenHistory?.()}
              onOpenFileSearch={props.onOpenFileSearch}
              onOpenTerminal={props.onOpenTerminal}
              onOpenSideQuestion={props.onOpenSideQuestion}
              onOpenSubagent={props.onOpenSubagent}
            />
          </div>

          <Show when={changesMounted()}>
            <div class="rp-tab-panel" hidden={props.activeTab !== 'changes'}>
              <Loading>
                <GitPanel
                  cwd={props.cwd}
                  readOnly={isRemoteWorkspaceKey(props.cwd)}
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
            </div>
          </Show>

          <Show when={filesMounted()}>
            <div class="rp-tab-panel" hidden={props.activeTab !== 'files'}>
              <Loading>
                <FileTree
                  cwd={props.cwd}
                  readOnly={isRemoteWorkspaceKey(props.cwd)}
                  active={props.activeTab === 'files'}
                  onFileClick={(path) => props.onFileClick(path)}
                  onFileDeleted={props.onFileDeleted}
                  onFileRenamed={props.onFileRenamed}
                />
              </Loading>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}
