/** Unified Side Panel: resize handle, tabbed header, context-scoped rails. */

import { createMemo, createSignal, createTrackedEffect, lazy, Loading, Show } from 'solid-js'
import { useFileContentCache } from '../../hooks/useFileContentCache'
import { useGitHistoryState } from '../../hooks/useGitHistoryState'
import { isInlineSubagentGate, pendingExtensionUiRequests } from '../../lib/extensionUiStore'
import * as pt from '../../lib/previewTabs'
import { useAppearanceState } from '../../lib/useAppearanceState'
import { ResizeHandle } from '../ResizeHandle'
import type { ConversationPreviewSplitProps } from './conversationWorkspaceTypes'
import { FloatingChatInput } from './FloatingChatInput'
import { ReviewSplitView } from './ReviewSplitView'
import { SidePanelFilesView } from './SidePanelFileRail'
import { SidePanelHeader } from './SidePanelHeader'
import { SubagentBlockedBanner } from './SubagentBlockedBanner'

const GitHistoryTab = lazy(() =>
  import('../git/GitHistoryTab').then((m) => ({ default: m.GitHistoryTab }))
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
const BrowserTab = lazy(() =>
  import('../browser/BrowserTab').then((m) => ({ default: m.BrowserTab }))
)

const RAIL_MIN_PANEL_WIDTH = 640

export function ConversationPreviewSplit(props: ConversationPreviewSplitProps) {
  const fm = props.fm
  const appearance = useAppearanceState()
  const fileCache = useFileContentCache()
  const [hasOpenedOnce, setHasOpenedOnce] = createSignal(false)
  const [subagentRailOpen, setSubagentRailOpen] = createSignal(false)

  createTrackedEffect(() => {
    if (props.sidePanelOpen && fm.openFiles().length > 0) setHasOpenedOnce(true)
  })
  const fileTabs = createMemo(() => fm.openFiles().filter((t) => !pt.isSpecialPreviewTab(t)))
  const hasFilesEmptyTab = createMemo(() => fm.openFiles().some(pt.isFilesPreviewTab))
  const hasReviewTab = createMemo(() => fm.openFiles().some(pt.isDiffPreviewTab))
  const hasHistoryTab = createMemo(() => fm.openFiles().some(pt.isHistoryPreviewTab))
  const hasNewTab = createMemo(() => fm.openFiles().some(pt.isNewPreviewTab))
  const hasSideQuestionTab = createMemo(() => fm.openFiles().some(pt.isSideQuestionTab))
  const hasBrowserTab = createMemo(() => fm.openFiles().some(pt.isBrowserTab))

  const isFilesEmptyActive = createMemo(() => pt.isFilesPreviewTab(props.activePreviewTab()))
  const activeRealFilePath = createMemo(() => {
    const tab = props.activePreviewTab()
    return tab && !pt.isSpecialPreviewTab(tab) ? tab : null
  })
  const isFileOrFilesActive = createMemo(
    () => isFilesEmptyActive() || activeRealFilePath() !== null
  )
  const isReviewActive = createMemo(() => pt.isDiffPreviewTab(props.activePreviewTab()))
  const isHistoryActive = createMemo(() => pt.isHistoryPreviewTab(props.activePreviewTab()))
  const isNewTabActive = createMemo(() => pt.isNewPreviewTab(props.activePreviewTab()))
  const isSideQuestionActive = createMemo(() => pt.isSideQuestionTab(props.activePreviewTab()))
  const isBrowserActive = createMemo(() => pt.isBrowserTab(props.activePreviewTab()))
  const activeSubagentId = createMemo(() => pt.parseSubagentPreviewTab(props.activePreviewTab()))
  const showSubagentRailToggle = createMemo(
    () =>
      activeSubagentId() !== null &&
      (props.subagents.some((node) => node.childConversationIds.length > 0) ||
        pendingExtensionUiRequests().some((req) =>
          isInlineSubagentGate(req, props.activeParentConversationId)
        ))
  )

  const fileRailVisible = createMemo(
    () => props.sidePanelOpen && isFileOrFilesActive() && props.fileRailOpen
  )
  const changesRailVisible = createMemo(
    () => props.sidePanelOpen && isReviewActive() && props.changesRailOpen
  )
  const effectiveWidth = createMemo(() => {
    const subRail = props.sidePanelOpen && showSubagentRailToggle() && subagentRailOpen()
    return fileRailVisible() || changesRailVisible() || subRail
      ? Math.max(props.previewWidth, RAIL_MIN_PANEL_WIDTH)
      : props.previewWidth
  })
  const showResizeHandle = createMemo(() => props.sidePanelOpen && !props.sidePanelExpanded)
  const sideQuestionSessionKey = createMemo(() =>
    props.activeParentConversationId !== null
      ? `durable://${props.activeParentConversationId}`
      : props.cwd
  )
  const requestedGitPath = createMemo(() => fm.activeDiff()?.path ?? null)

  const gitHistoryState = useGitHistoryState({
    activeTab: () => (props.sidePanelOpen && isHistoryActive() ? 'history' : 'changes'),
    cwd: () => props.cwd,
    isMounted: () => true,
  })

  const showFloatingChat = createMemo(
    () =>
      Boolean(props.floatingChat) &&
      props.sidePanelOpen &&
      props.sidePanelExpanded &&
      appearance().floatingChatInput &&
      !isBrowserActive() &&
      !isSideQuestionActive() &&
      activeSubagentId() === null
  )

  return (
    <Show when={hasOpenedOnce() && fm.openFiles().length > 0}>
      <Show when={showResizeHandle()}>
        <ResizeHandle direction="horizontal" onResize={props.onResizePreview} />
      </Show>
      <div
        class={`main-panel-preview${showFloatingChat() ? ' main-panel-preview--floating-chat' : ''}`}
        hidden={!props.sidePanelOpen}
        style={props.sidePanelExpanded ? undefined : { width: `${effectiveWidth()}px` }}
      >
        <SidePanelHeader
          files={fm.openFiles()}
          activeIndex={fm.activeFileIdx()}
          subagents={props.subagents}
          expanded={props.sidePanelExpanded}
          showSubagentRailToggle={showSubagentRailToggle()}
          subagentRailOpen={subagentRailOpen()}
          onSelect={(index) => fm.setActiveFileIdx(index)}
          onCloseTab={fm.closeFile}
          onNewTab={fm.openNewTab}
          onToggleExpanded={props.onToggleExpanded}
          onToggleSubagentRail={() => setSubagentRailOpen((prev) => !prev)}
          onCloseSidePanel={props.onCloseSidePanel}
        />

        <Show when={props.sidePanelOpen && props.sidePanelExpanded}>
          <SubagentBlockedBanner
            activeRootConversationId={props.activeParentConversationId}
            subagents={props.subagents}
            excludeChildConversationId={activeSubagentId()}
            compact
            onOpenSubagent={(childId) => fm.openSubagentTab(childId, true)}
          />
        </Show>

        <div class="main-panel-preview-body">
          <Loading>
            <div class="preview-tab-panel" hidden={!isFileOrFilesActive()}>
              <SidePanelFilesView
                cwd={props.cwd}
                workspaceName={props.workspaceName}
                fileTabs={fileTabs()}
                activePreviewTab={props.activePreviewTab()}
                activeRealFilePath={activeRealFilePath()}
                hasFilesEmptyTab={hasFilesEmptyTab()}
                isFilesEmptyActive={isFilesEmptyActive()}
                sidePanelOpen={props.sidePanelOpen}
                fileSearchOpen={fm.fileSearchOpen()}
                fileFindOpen={fm.fileFindOpen()}
                fileRailOpen={props.fileRailOpen}
                fileRailVisible={fileRailVisible()}
                onToggleFileRail={props.onToggleFileRail}
                onRequestFileSearch={props.onRequestFileSearch}
                onFindOpened={props.onFindOpened}
                onAddLineComment={fm.addLineComment}
                onCloseFileTab={fm.closeTabById}
                onFileClick={fm.openFile}
                onFileDeleted={fm.closeDeletedFilePreviews}
                onFileRenamed={fm.renameFileInPreviews}
              />
            </div>

            <Show when={hasReviewTab()}>
              <div class="preview-tab-panel" hidden={!isReviewActive()}>
                <ReviewSplitView
                  cwd={props.cwd}
                  source={props.reviewSource()}
                  onSourceChange={props.setReviewSource}
                  agentReview={props.agentReview}
                  requestedGitPath={requestedGitPath()}
                  requestedDiffSelection={props.requestedDiffSelection}
                  onConsumeRequestedDiffSelection={props.onConsumeRequestedDiffSelection}
                  comments={fm.lineComments()}
                  onAddComment={fm.addLineComment}
                  onRemoveComment={fm.removeLineComment}
                  fileContentFor={fileCache.fileContentFor}
                  ensureFileContent={fileCache.ensureFileContent}
                  changesRailOpen={props.changesRailOpen}
                  onToggleChangesRail={props.onToggleChangesRail}
                  changeCount={props.changeCount}
                  onDiffOpen={fm.handleDiffOpen}
                  onCommitFileClick={fm.openCommitDiff}
                  onSyncLabelChange={props.onSyncLabelChange}
                  onSyncActionChange={props.onSyncActionChange}
                  onSyncMessageChange={props.onSyncMessageChange}
                  onOpenHistory={fm.openHistoryTab}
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
                  onOpenHistory={fm.openHistoryTab}
                  onOpenSideQuestion={() => props.onOpenSideQuestion()}
                  onOpenBrowser={fm.openBrowserTab}
                  onOpenSubagent={(childId) => fm.openSubagentTab(childId)}
                />
              </div>
            </Show>

            <Show when={hasBrowserTab()}>
              <div class="preview-tab-panel" hidden={!isBrowserActive()}>
                <BrowserTab
                  active={isBrowserActive}
                  onAttachConsole={fm.addBrowserConsole}
                  onAttachImage={fm.addAttachedImage}
                  onTrackPendingImage={fm.trackPendingImage}
                  pendingUrl={fm.pendingBrowserUrl}
                  onConsumePendingUrl={fm.consumePendingBrowserUrl}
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
                    railOpen={subagentRailOpen()}
                    onSelectSubagent={(nextId) => fm.openSubagentTab(nextId, true)}
                    onOpenFile={fm.openFile}
                    onOpenDiff={props.onOpenDiff}
                    onStopSubagent={props.onStopSubagent}
                    onSendMessage={props.onSendSubagentMessage}
                  />
                </div>
              )}
            </Show>

            <Show when={hasHistoryTab()}>
              <div class="preview-tab-panel" hidden={!isHistoryActive()}>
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
                  onCommitFileClick={fm.openCommitDiff}
                />
              </div>
            </Show>
          </Loading>
        </div>
        <Show when={showFloatingChat() ? props.floatingChat : null}>
          {(chat) => (
            <FloatingChatInput
              value={chat().value}
              isStreaming={chat().isStreaming}
              queueMode={chat().queueMode}
              onInput={chat().onInput}
              onSend={chat().onSend}
              onAbort={chat().onAbort}
              onRestoreSplit={chat().onRestoreSplit}
            />
          )}
        </Show>
      </div>
    </Show>
  )
}
