/** Pure reactive tab/rail/width derivations for ConversationPreviewSplit. */

import { createMemo, createSignal, createTrackedEffect, type Accessor } from 'solid-js'
import { computePreviewMaxWidth, PREVIEW_MIN } from '../../hooks/useWorkbenchLayout'
import { isInlineSubagentGate, pendingExtensionUiRequests } from '../../lib/extensionUiStore'
import type { OpenPiSubagentNode } from '../../lib/ipc'
import * as pt from '../../lib/previewTabs'

export const RAIL_MIN_PANEL_WIDTH = 640

export interface PreviewTabStateInput {
  openFiles: Accessor<readonly string[]>
  activePreviewTab: Accessor<string>
  sidePanelOpen: Accessor<boolean>
  sidePanelExpanded: Accessor<boolean>
  fileRailOpen: Accessor<boolean>
  changesRailOpen: Accessor<boolean>
  subagentRailOpen: Accessor<boolean>
  previewWidth: Accessor<number>
  containerWidth?: Accessor<number>
  viewportWidth?: Accessor<number>
  activeParentConversationId: Accessor<number | null>
  subagents: Accessor<readonly OpenPiSubagentNode[]>
}

export function usePreviewContainerBounds(
  active: Accessor<boolean>,
  previewEl: Accessor<HTMLDivElement | undefined>
) {
  const [containerWidth, setContainerWidth] = createSignal(0)
  const [viewportWidth, setViewportWidth] = createSignal(0)

  createTrackedEffect(() => {
    if (!active()) return
    const parent = previewEl()?.parentElement
    if (!parent) return
    const measure = () => {
      setContainerWidth(Math.round(parent.clientWidth))
      setViewportWidth(Math.round(window.innerWidth))
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(parent)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  })

  return { containerWidth, viewportWidth }
}

export function usePreviewTabState(input: PreviewTabStateInput) {
  const fileTabs = createMemo(() => input.openFiles().filter((t) => !pt.isSpecialPreviewTab(t)))
  const hasFilesEmptyTab = createMemo(() => input.openFiles().some(pt.isFilesPreviewTab))
  const hasReviewTab = createMemo(() => input.openFiles().some(pt.isDiffPreviewTab))
  const hasHistoryTab = createMemo(() => input.openFiles().some(pt.isHistoryPreviewTab))
  const hasNewTab = createMemo(() => input.openFiles().some(pt.isNewPreviewTab))
  const hasSideQuestionTab = createMemo(() => input.openFiles().some(pt.isSideQuestionTab))
  const hasBrowserTab = createMemo(() => input.openFiles().some(pt.isBrowserTab))

  const isFilesEmptyActive = createMemo(() => pt.isFilesPreviewTab(input.activePreviewTab()))
  const activeRealFilePath = createMemo(() => {
    const tab = input.activePreviewTab()
    return tab && !pt.isSpecialPreviewTab(tab) ? tab : null
  })
  const isFileOrFilesActive = createMemo(
    () => isFilesEmptyActive() || activeRealFilePath() !== null
  )
  const isReviewActive = createMemo(() => pt.isDiffPreviewTab(input.activePreviewTab()))
  const isHistoryActive = createMemo(() => pt.isHistoryPreviewTab(input.activePreviewTab()))
  const isNewTabActive = createMemo(() => pt.isNewPreviewTab(input.activePreviewTab()))
  const isSideQuestionActive = createMemo(() => pt.isSideQuestionTab(input.activePreviewTab()))
  const isBrowserActive = createMemo(() => pt.isBrowserTab(input.activePreviewTab()))
  const activeSubagentId = createMemo(() => pt.parseSubagentPreviewTab(input.activePreviewTab()))
  const showSubagentRailToggle = createMemo(
    () =>
      activeSubagentId() !== null &&
      (input.subagents().some((node) => node.childConversationIds.length > 0) ||
        pendingExtensionUiRequests().some((req) =>
          isInlineSubagentGate(req, input.activeParentConversationId())
        ))
  )

  const fileRailVisible = createMemo(
    () => input.sidePanelOpen() && isFileOrFilesActive() && input.fileRailOpen()
  )
  const changesRailVisible = createMemo(
    () => input.sidePanelOpen() && isReviewActive() && input.changesRailOpen()
  )
  const effectiveMaxWidth = createMemo(() =>
    computePreviewMaxWidth(input.containerWidth?.() ?? 0, input.viewportWidth?.() ?? 0)
  )
  const effectiveMinWidth = createMemo(() => {
    const subRail = input.sidePanelOpen() && showSubagentRailToggle() && input.subagentRailOpen()
    const requestedMin =
      fileRailVisible() || changesRailVisible() || subRail ? RAIL_MIN_PANEL_WIDTH : PREVIEW_MIN
    return Math.min(requestedMin, effectiveMaxWidth())
  })
  const effectiveWidth = createMemo(() =>
    Math.min(effectiveMaxWidth(), Math.max(input.previewWidth(), effectiveMinWidth()))
  )
  const showResizeHandle = createMemo(() => input.sidePanelOpen() && !input.sidePanelExpanded())

  return {
    fileTabs,
    hasFilesEmptyTab,
    hasReviewTab,
    hasHistoryTab,
    hasNewTab,
    hasSideQuestionTab,
    hasBrowserTab,
    isFilesEmptyActive,
    activeRealFilePath,
    isFileOrFilesActive,
    isReviewActive,
    isHistoryActive,
    isNewTabActive,
    isSideQuestionActive,
    isBrowserActive,
    activeSubagentId,
    showSubagentRailToggle,
    fileRailVisible,
    changesRailVisible,
    effectiveMinWidth,
    effectiveMaxWidth,
    effectiveWidth,
    showResizeHandle,
  }
}
