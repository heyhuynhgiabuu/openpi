/**
 * The preview split: resize handle plus the right-hand pane showing open-file
 * previews, the agent-review pane, New Tab launcher, Subagent Inspector, or Git history.
 * File, Review, New Tab, and Git History panels stay mounted/hidden so drafts and
 * scroll positions survive tab switches.
 */

import { createMemo, For, lazy, Loading, Show } from 'solid-js'
import { GitBranch, X } from '@/lib/icons'
import { useFileContentCache } from '../../hooks/useFileContentCache'
import { useGitHistoryState } from '../../hooks/useGitHistoryState'
import type { useAppFileManager } from '../../hooks/useAppFileManager'
import type { useAgentReviewChanges } from '../../hooks/useAgentReviewChanges'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import { FileTabBar } from '../FileTabBar'
import { ResizeHandle } from '../ResizeHandle'
import {
  isDiffPreviewTab,
  isNewPreviewTab,
  isSideQuestionTab,
  isSpecialPreviewTab,
  makeSubagentPreviewTab,
  parseSubagentPreviewTab,
} from '../../lib/previewTabs'

const FilePreviewPane = lazy(() =>
  import('../FilePreviewPane').then((m) => ({ default: m.FilePreviewPane }))
)
const GitHistoryTab = lazy(() =>
  import('../git/GitHistoryTab').then((m) => ({ default: m.GitHistoryTab }))
)
const ReviewPane = lazy(() =>
  import('../review/ReviewPane').then((m) => ({ default: m.ReviewPane }))
)
const NewTabLauncher = lazy(() =>
  import('./NewTabLauncher').then((m) => ({ default: m.NewTabLauncher }))
)
const SubagentInspectorTab = lazy(() =>
  import('./SubagentInspectorTab').then((m) => ({ default: m.SubagentInspectorTab }))
)
const SideQuestionTab = lazy(() =>
  import('./SideQuestionTab').then((m) => ({ default: m.SideQuestionTab }))
)

type Fm = ReturnType<typeof useAppFileManager>
type AgentReview = ReturnType<typeof useAgentReviewChanges>

export function ConversationPreviewSplit(props: {
  fm: Fm
  agentReview: AgentReview
  cwd: string
  workspaceName: string
  /** The currently open file tab ('' when none). */
  activePreviewTab: () => string
  historyActive: () => boolean
  setHistoryActive: (value: boolean) => void
  reviewSource: () => 'git' | 'last-turn'
  setReviewSource: (value: 'git' | 'last-turn') => void
  onOpenReview: (preferLastTurn?: boolean) => void
  showGitHistory: boolean
  onShowGitHistoryChange: (show: boolean) => void
  onResizePreview: (delta: number) => void
  previewWidth: number
  onRequestFileSearch: () => void
  onFindOpened: () => void
  activeParentConversationId: number | null
  subagents: readonly OpenPiSubagentNode[]
  displayPreferences: DisplayPreferences
  changeCount: number | null
  onOpenFiles: () => void
  onOpenChanges: () => void
  pendingSideQuestion: string | null
  onConsumePendingSideQuestion: () => void
  onOpenSideQuestion: (question?: string) => void
  onOpenFullViewSubagent: (childConversationId: number) => void
  onStopSubagent?: (selector: { name?: string; childConversationId?: number }) => Promise<void>
}) {
  const fm = props.fm
  const fileCache = useFileContentCache()

  const gitHistoryState = useGitHistoryState({
    activeTab: () => (props.historyActive() ? ('history' as const) : ('changes' as const)),
    cwd: () => props.cwd,
    isMounted: () => true,
  })

  const fileTabs = createMemo(() => fm.openFiles().filter((tab) => !isSpecialPreviewTab(tab)))
  const hasReviewTab = createMemo(() => fm.openFiles().some((tab) => isDiffPreviewTab(tab)))
  const hasNewTab = createMemo(() => fm.openFiles().some((tab) => isNewPreviewTab(tab)))
  const hasSideQuestionTab = createMemo(() => fm.openFiles().some((tab) => isSideQuestionTab(tab)))
  const isReviewActive = createMemo(
    () => !props.historyActive() && isDiffPreviewTab(props.activePreviewTab())
  )
  const isNewTabActive = createMemo(
    () => !props.historyActive() && isNewPreviewTab(props.activePreviewTab())
  )
  const isSideQuestionActive = createMemo(
    () => !props.historyActive() && isSideQuestionTab(props.activePreviewTab())
  )
  const activeSubagentId = createMemo(() =>
    props.historyActive() ? null : parseSubagentPreviewTab(props.activePreviewTab())
  )
  const activeTabIndex = createMemo(() => (props.historyActive() ? -1 : fm.activeFileIdx()))
  const sideQuestionSessionKey = createMemo(() =>
    props.activeParentConversationId !== null
      ? `durable://${props.activeParentConversationId}`
      : props.cwd
  )

  return (
    <>
      <ResizeHandle direction="horizontal" onResize={props.onResizePreview} />
      <div class="main-panel-preview" style={{ width: `${props.previewWidth}px` }}>
        <div class="main-panel-preview-header">
          <Show when={props.showGitHistory}>
            <div
              role="tab"
              tabindex={0}
              aria-selected={props.historyActive() ? 'true' : 'false'}
              class={`gh-btn${props.historyActive() ? ' gh-btn--active' : ''}`}
              title="Git History"
              onClick={() => props.setHistoryActive(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  props.setHistoryActive(true)
                }
              }}
            >
              <GitBranch size={13} />
              <span>History</span>
              <button
                type="button"
                class="ftb-tab-close"
                title="Close Git History"
                aria-label="Close Git History"
                onClick={(event) => {
                  event.stopPropagation()
                  props.onShowGitHistoryChange(false)
                }}
              >
                <X size={11} strokeWidth={2.2} />
              </button>
            </div>
          </Show>
          <Show when={fm.openFiles().length > 0}>
            <FileTabBar
              files={fm.openFiles()}
              activeIndex={activeTabIndex()}
              subagents={props.subagents}
              onSelect={(index) => {
                props.setHistoryActive(false)
                fm.setActiveFileIdx(index)
              }}
              onClose={fm.closeFile}
              onNewTab={() => {
                props.setHistoryActive(false)
                fm.openNewTab()
              }}
            />
          </Show>
        </div>

        <Loading>
          <For each={fileTabs()}>
            {(relPath) => {
              const isActive = createMemo(
                () => !props.historyActive() && props.activePreviewTab() === relPath
              )
              const isBackground = createMemo(() => fm.fileSearchOpen() || !isActive())
              const isFindOpen = createMemo(() => isActive() && fm.fileFindOpen())
              return (
                <div class="preview-tab-panel" hidden={!isActive()}>
                  <FilePreviewPane
                    relativePath={relPath}
                    cwd={props.cwd}
                    workspaceName={props.workspaceName}
                    background={isBackground()}
                    findOpen={isFindOpen()}
                    onFindOpened={props.onFindOpened}
                    onAddLineComment={fm.addLineComment}
                    onClose={() => fm.closeTabById(relPath)}
                  />
                </div>
              )
            }}
          </For>

          <Show when={hasReviewTab()}>
            <div class="preview-tab-panel" hidden={!isReviewActive()}>
              <ReviewPane
                cwd={props.cwd}
                source={props.reviewSource()}
                onSourceChange={props.setReviewSource}
                agentReview={props.agentReview}
                requestedGitPath={fm.activeDiff()?.path ?? null}
                comments={fm.lineComments()}
                onAddComment={fm.addLineComment}
                onRemoveComment={fm.removeLineComment}
                fileContentFor={fileCache.fileContentFor}
                ensureFileContent={fileCache.ensureFileContent}
              />
            </div>
          </Show>

          <Show when={hasNewTab()}>
            <div class="preview-tab-panel" hidden={!isNewTabActive()}>
              <NewTabLauncher
                subagents={props.subagents}
                changeCount={props.changeCount}
                reviewChangeCount={props.agentReview.changes.length}
                onOpenReview={() => props.onOpenReview()}
                onOpenFileSearch={props.onRequestFileSearch}
                onOpenFiles={props.onOpenFiles}
                onOpenChanges={props.onOpenChanges}
                onOpenHistory={() => {
                  props.onShowGitHistoryChange(true)
                  props.setHistoryActive(true)
                }}
                onOpenSideQuestion={() => props.onOpenSideQuestion()}
                onOpenSubagent={(childId) => {
                  props.setHistoryActive(false)
                  fm.openSubagentTab(childId)
                }}
              />
            </div>
          </Show>

          <Show when={hasSideQuestionTab()}>
            <div class="preview-tab-panel" hidden={!isSideQuestionActive()}>
              <SideQuestionTab
                cwd={props.cwd}
                sessionKey={sideQuestionSessionKey()}
                pendingQuestion={props.pendingSideQuestion}
                onConsumePendingQuestion={props.onConsumePendingSideQuestion}
                onOpenFile={fm.openFile}
              />
            </div>
          </Show>

          <Show when={activeSubagentId()}>
            {(childId) => (
              <div class="preview-tab-panel">
                <SubagentInspectorTab
                  childConversationId={childId()}
                  activeParentConversationId={props.activeParentConversationId}
                  subagents={props.subagents}
                  displayPreferences={props.displayPreferences}
                  onSelectSubagent={(nextId) => fm.openSubagentTab(nextId, true)}
                  onOpenFile={fm.openFile}
                  onOpenFullView={(targetId) => {
                    fm.closeTabById(makeSubagentPreviewTab(targetId))
                    props.onOpenFullViewSubagent(targetId)
                  }}
                  onStopSubagent={props.onStopSubagent}
                />
              </div>
            )}
          </Show>

          <Show when={props.showGitHistory}>
            <div class="preview-tab-panel" hidden={!props.historyActive()}>
              <GitHistoryTab
                history={gitHistoryState.history()}
                historyQuery={gitHistoryState.historyQuery()}
                historyLoading={gitHistoryState.historyLoading()}
                historyError={gitHistoryState.historyError()}
                selectedCommit={gitHistoryState.selectedCommit()}
                graphColumnsByHash={gitHistoryState.graphColumnsByHash()}
                maxGraphColumns={gitHistoryState.maxGraphColumns()}
                onHistoryQueryChange={gitHistoryState.setHistoryQuery}
                onLoadHistory={(query) => void gitHistoryState.loadHistory(query)}
                onSelectCommit={gitHistoryState.setSelectedCommit}
              />
            </div>
          </Show>
        </Loading>
      </div>
    </>
  )
}
