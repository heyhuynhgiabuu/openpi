/** Unified Side Panel: resize handle, tabbed header, context-scoped rails. */

import { createMemo, createSignal, createTrackedEffect, lazy, Loading, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import { useFileContentCache } from '../../hooks/useFileContentCache'
import { useGitHistoryState } from '../../hooks/useGitHistoryState'
import { useAppearanceState } from '../../lib/useAppearanceState'
import { ResizeHandle } from '../ResizeHandle'
import type { ConversationPreviewSplitProps } from './conversationWorkspaceTypes'
import { FloatingChatInput } from './FloatingChatInput'
import { ReviewSplitView } from './ReviewSplitView'
import { SidePanelFilesView } from './SidePanelFileRail'
import { SidePanelHeader } from './SidePanelHeader'
import { SubagentBlockedBanner } from './SubagentBlockedBanner'
import { usePreviewContainerBounds, usePreviewTabState } from './usePreviewTabState'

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

export function ConversationPreviewSplit(props: ConversationPreviewSplitProps) {
  const fm = props.fm
  const appearance = useAppearanceState()
  const fileCache = useFileContentCache()
  const [hasOpenedOnce, setHasOpenedOnce] = createSignal(false)
  const [subagentRailOpen, setSubagentRailOpen] = createSignal(false)
  const [previewEl, setPreviewEl] = createSignal<HTMLDivElement | undefined>(undefined)

  createTrackedEffect(() => {
    if (props.sidePanelOpen && fm.openFiles().length > 0) setHasOpenedOnce(true)
  })
  const bounds = usePreviewContainerBounds(
    () => props.sidePanelOpen && !props.sidePanelExpanded && fm.openFiles().length > 0,
    previewEl
  )
  const tabs = usePreviewTabState({
    openFiles: () => fm.openFiles(),
    activePreviewTab: () => props.activePreviewTab(),
    sidePanelOpen: () => props.sidePanelOpen,
    sidePanelExpanded: () => props.sidePanelExpanded,
    fileRailOpen: () => props.fileRailOpen,
    changesRailOpen: () => props.changesRailOpen,
    subagentRailOpen,
    previewWidth: () => props.previewWidth,
    containerWidth: bounds.containerWidth,
    viewportWidth: bounds.viewportWidth,
    activeParentConversationId: () => props.activeParentConversationId,
    subagents: () => props.subagents,
  })
  const sideQuestionSessionKey = createMemo(() =>
    props.activeParentConversationId !== null
      ? `durable://${props.activeParentConversationId}`
      : props.cwd
  )
  const requestedGitPath = createMemo(() => fm.activeDiff()?.path ?? null)

  const gitHistoryState = useGitHistoryState({
    activeTab: () => (props.sidePanelOpen && tabs.isHistoryActive() ? 'history' : 'changes'),
    cwd: () => props.cwd,
    isMounted: () => true,
  })

  const showFloatingChat = createMemo(
    () =>
      Boolean(props.floatingChat) &&
      props.sidePanelOpen &&
      props.sidePanelExpanded &&
      appearance().floatingChatInput &&
      !tabs.isBrowserActive() &&
      !tabs.isSideQuestionActive() &&
      tabs.activeSubagentId() === null
  )

  return (
    <Show when={hasOpenedOnce() && fm.openFiles().length > 0}>
      <Show when={tabs.showResizeHandle()}>
        <ResizeHandle
          direction="horizontal"
          ariaLabel="Resize side panel"
          valueNow={tabs.effectiveWidth()}
          valueMin={tabs.effectiveMinWidth()}
          valueMax={tabs.effectiveMaxWidth()}
          onResize={(delta) =>
            props.onResizePreview(delta, tabs.effectiveMinWidth(), tabs.effectiveMaxWidth())
          }
        />
      </Show>
      <div
        ref={setPreviewEl}
        class={`main-panel-preview${showFloatingChat() ? ' main-panel-preview--floating-chat' : ''}`}
        hidden={!props.sidePanelOpen}
        style={props.sidePanelExpanded ? undefined : { width: `${tabs.effectiveWidth()}px` }}
      >
        <SidePanelHeader
          files={fm.openFiles()}
          activeIndex={fm.activeFileIdx()}
          subagents={props.subagents}
          expanded={props.sidePanelExpanded}
          showSubagentRailToggle={tabs.showSubagentRailToggle()}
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
            excludeChildConversationId={tabs.activeSubagentId()}
            compact
            onOpenSubagent={(childId) => fm.openSubagentTab(childId, true)}
          />
        </Show>

        <div class="main-panel-preview-body">
          <Loading>
            <div class="preview-tab-panel" hidden={!tabs.isFileOrFilesActive()}>
              <SidePanelFilesView
                cwd={props.cwd}
                workspaceName={props.workspaceName}
                fileTabs={tabs.fileTabs()}
                activePreviewTab={props.activePreviewTab()}
                activeRealFilePath={tabs.activeRealFilePath()}
                hasFilesEmptyTab={tabs.hasFilesEmptyTab()}
                isFilesEmptyActive={tabs.isFilesEmptyActive()}
                sidePanelOpen={props.sidePanelOpen}
                fileSearchOpen={fm.fileSearchOpen()}
                fileFindOpen={fm.fileFindOpen()}
                fileRailOpen={props.fileRailOpen}
                fileRailVisible={tabs.fileRailVisible()}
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

            <Show when={tabs.hasReviewTab()}>
              <div class="preview-tab-panel" hidden={!tabs.isReviewActive()}>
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

            <Show when={tabs.hasNewTab()}>
              <div class="preview-tab-panel" hidden={!tabs.isNewTabActive()}>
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
                  onOpenBrowser={
                    runtimeCapabilities().browserAvailable ? fm.openBrowserTab : undefined
                  }
                  onOpenSubagent={(childId) => fm.openSubagentTab(childId)}
                />
              </div>
            </Show>

            <Show when={tabs.hasBrowserTab()}>
              <div class="preview-tab-panel" hidden={!tabs.isBrowserActive()}>
                <BrowserTab
                  active={tabs.isBrowserActive}
                  onAttachConsole={fm.addBrowserConsole}
                  onAttachImage={fm.addAttachedImage}
                  onTrackPendingImage={fm.trackPendingImage}
                  pendingUrl={fm.pendingBrowserUrl}
                  onConsumePendingUrl={fm.consumePendingBrowserUrl}
                />
              </div>
            </Show>

            <Show when={tabs.hasSideQuestionTab()}>
              <div class="preview-tab-panel" hidden={!tabs.isSideQuestionActive()}>
                <SideQuestionTab
                  cwd={props.cwd}
                  sessionKey={sideQuestionSessionKey()}
                  pendingQuestion={props.pendingSideQuestion}
                  onConsumePendingQuestion={props.onConsumePendingSideQuestion}
                  onOpenFile={fm.openFile}
                />
              </div>
            </Show>

            <Show when={tabs.activeSubagentId()}>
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

            <Show when={tabs.hasHistoryTab()}>
              <div class="preview-tab-panel" hidden={!tabs.isHistoryActive()}>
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
