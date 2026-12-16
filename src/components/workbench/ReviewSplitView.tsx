import { createMemo, createSignal, createTrackedEffect, lazy, Loading, Show } from 'solid-js'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { FileLineComment, NewFileLineComment } from '../../lib/fileLineComments'
import type { GitChangedFile, GitFileDiff, GitSyncAction } from '../../lib/ipc'
import { isRemoteWorkspaceKey } from '../../lib/workspaceLocation'
import { ReviewPane, type ReviewGitSelection } from '../review/ReviewPane'
import type { ReviewSource } from '../review/ReviewPaneToolbar'

const GitPanel = lazy(() => import('../git/GitPanel').then((m) => ({ default: m.GitPanel })))

export interface ReviewSplitViewProps {
  cwd: string
  source: ReviewSource
  onSourceChange: (source: ReviewSource) => void
  agentReview: ReturnType<typeof useAgentReviewChanges>
  requestedGitPath?: string | null
  requestedDiffSelection?: ReviewGitSelection | null
  onConsumeRequestedDiffSelection?: () => void
  comments: FileLineComment[]
  onAddComment: (comment: NewFileLineComment) => void
  onRemoveComment: (id: string) => void
  fileContentFor: (path: string) => string | null
  ensureFileContent: (path: string) => Promise<string | null>
  changesRailOpen: boolean
  onToggleChangesRail: () => void
  changeCount: number | null
  onDiffOpen: (diff: GitFileDiff, files: GitChangedFile[], index: number) => void
  onCommitFileClick?: (commitHash: string, filePath: string, allFilePaths: string[]) => void
  onSyncLabelChange?: (label: string) => void
  onSyncActionChange?: (action: GitSyncAction | null) => void
  onSyncMessageChange?: (message: string | null) => void
  onOpenHistory?: () => void
}

export function ReviewSplitView(props: ReviewSplitViewProps) {
  const [railMounted, setRailMounted] = createSignal(false)
  const [gitSyncVersion, setGitSyncVersion] = createSignal(0)
  const [requestedSelection, setRequestedSelection] = createSignal<ReviewGitSelection | null>(null)
  const readOnly = createMemo(() => isRemoteWorkspaceKey(props.cwd))

  createTrackedEffect(() => {
    if (props.changesRailOpen) setRailMounted(true)
  })

  const notifyGitMutated = () => setGitSyncVersion((v) => v + 1)

  const handleSelectChangeFile = (path: string) => {
    props.onSourceChange('git')
    setRequestedSelection({ path, nonce: Date.now() })
  }

  const effectiveSelection = createMemo<ReviewGitSelection | null>(() => {
    const external = props.requestedDiffSelection ?? null
    const local = requestedSelection()
    if (!external) return local
    if (!local) return external
    return external.nonce >= local.nonce ? external : local
  })

  const consumeSelection = () => {
    setRequestedSelection(null)
    props.onConsumeRequestedDiffSelection?.()
  }

  return (
    <div class="side-panel-split-row">
      <div class="side-panel-split-main">
        <ReviewPane
          cwd={props.cwd}
          source={props.source}
          onSourceChange={props.onSourceChange}
          agentReview={props.agentReview}
          requestedGitPath={props.requestedGitPath}
          requestedGitSelection={effectiveSelection()}
          onConsumeRequestedGitSelection={consumeSelection}
          gitSyncVersion={gitSyncVersion()}
          changesRailOpen={props.changesRailOpen}
          onToggleChangesRail={props.onToggleChangesRail}
          changeCount={props.changeCount}
          onGitMutated={notifyGitMutated}
          comments={props.comments}
          onAddComment={props.onAddComment}
          onRemoveComment={props.onRemoveComment}
          fileContentFor={props.fileContentFor}
          ensureFileContent={props.ensureFileContent}
        />
      </div>

      <aside
        class="side-panel-changes-rail"
        aria-label="Git changes rail"
        hidden={!props.changesRailOpen}
      >
        <div class="side-panel-rail-header">
          <span class="side-panel-rail-title">Changes</span>
          <Show when={props.changeCount && props.changeCount > 0}>
            <span class="rp-badge">{props.changeCount}</span>
          </Show>
        </div>
        <div class="side-panel-rail-body">
          <Show when={railMounted()}>
            <Loading>
              <GitPanel
                cwd={props.cwd}
                readOnly={readOnly()}
                activeTab="changes"
                hideHeader
                side="right"
                style={{ height: '100%', width: '100%', border: '0' }}
                syncVersion={gitSyncVersion()}
                onSelectChangeFile={handleSelectChangeFile}
                onGitMutated={notifyGitMutated}
                onDiffOpen={props.onDiffOpen}
                onCommitFileClick={props.onCommitFileClick}
                onSyncLabelChange={props.onSyncLabelChange}
                onSyncActionChange={props.onSyncActionChange}
                onSyncMessageChange={props.onSyncMessageChange}
                onOpenHistory={props.onOpenHistory}
              />
            </Loading>
          </Show>
        </div>
      </aside>
    </div>
  )
}
