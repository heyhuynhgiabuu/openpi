import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RAIL_MIN_PANEL_WIDTH,
  usePreviewTabState,
} from '../src/components/workbench/usePreviewTabState'
import {
  computePreviewMaxWidth,
  PREVIEW_MAX,
  PREVIEW_MIN,
  useWorkbenchLayout,
} from '../src/hooks/useWorkbenchLayout'
import type { OpenPiSubagentNode } from '../src/lib/ipc'
import { makeDiffPreviewTab, makeSubagentPreviewTab } from '../src/lib/previewTabs'

function makeSubagentNode(): OpenPiSubagentNode {
  return {
    taskId: 1,
    kind: 'subagent',
    conversationId: 1,
    childConversationIds: [10],
    status: 'running',
    background: true,
    abortRequested: false,
    name: 'Explorer',
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('computePreviewMaxWidth', () => {
  it('mirrors CSS min(820px, 64vw, calc(100% - 360px)) with min(320px, 100%) precedence', () => {
    expect(computePreviewMaxWidth(0, 0)).toBe(820)
    expect(computePreviewMaxWidth(1180, 1440)).toBe(820)
    expect(computePreviewMaxWidth(1056, 1100)).toBe(696)
    expect(computePreviewMaxWidth(856, 900)).toBe(496)
    expect(computePreviewMaxWidth(456, 500)).toBe(320)
    expect(computePreviewMaxWidth(280, 300)).toBe(280)
  })
})

describe('usePreviewTabState', () => {
  it('computes effectiveMinWidth, effectiveMaxWidth, and effectiveWidth for rails and container caps', () => {
    const [openFiles, setOpenFiles] = createSignal<readonly string[]>(['src/a.ts'])
    const [activePreviewTab, setActivePreviewTab] = createSignal('src/a.ts')
    const [sidePanelOpen, setSidePanelOpen] = createSignal(true)
    const [sidePanelExpanded] = createSignal(false)
    const [fileRailOpen, setFileRailOpen] = createSignal(false)
    const [changesRailOpen, setChangesRailOpen] = createSignal(false)
    const [subagentRailOpen, setSubagentRailOpen] = createSignal(false)
    const [previewWidth, setPreviewWidth] = createSignal(480)
    const [containerWidth, setContainerWidth] = createSignal(0)
    const [viewportWidth, setViewportWidth] = createSignal(0)
    const [subagents, setSubagents] = createSignal<readonly OpenPiSubagentNode[]>([])

    let dispose = () => {}
    const tabs = createRoot((d) => {
      dispose = d
      return usePreviewTabState({
        openFiles,
        activePreviewTab,
        sidePanelOpen,
        sidePanelExpanded,
        fileRailOpen,
        changesRailOpen,
        subagentRailOpen,
        previewWidth,
        containerWidth,
        viewportWidth,
        activeParentConversationId: () => 1,
        subagents,
      })
    })
    try {
      expect(tabs.effectiveMinWidth()).toBe(PREVIEW_MIN)
      expect(tabs.effectiveWidth()).toBe(480)
      expect(tabs.showResizeHandle()).toBe(true)

      setFileRailOpen(true)
      flush()
      expect(tabs.effectiveMinWidth()).toBe(RAIL_MIN_PANEL_WIDTH)
      expect(tabs.effectiveWidth()).toBe(RAIL_MIN_PANEL_WIDTH)

      setPreviewWidth(720)
      flush()
      expect(tabs.effectiveWidth()).toBe(720)

      setPreviewWidth(480)
      setFileRailOpen(false)
      const diffTab = makeDiffPreviewTab()
      setOpenFiles([diffTab])
      setActivePreviewTab(diffTab)
      setChangesRailOpen(true)
      flush()
      expect(tabs.effectiveMinWidth()).toBe(RAIL_MIN_PANEL_WIDTH)
      expect(tabs.effectiveWidth()).toBe(RAIL_MIN_PANEL_WIDTH)

      setChangesRailOpen(false)
      const subTab = makeSubagentPreviewTab(10)
      setOpenFiles([subTab])
      setActivePreviewTab(subTab)
      setSubagentRailOpen(true)
      flush()
      expect(tabs.showSubagentRailToggle()).toBe(false)
      expect(tabs.effectiveMinWidth()).toBe(PREVIEW_MIN)

      setSubagents([makeSubagentNode()])
      flush()
      expect(tabs.showSubagentRailToggle()).toBe(true)
      expect(tabs.effectiveMinWidth()).toBe(RAIL_MIN_PANEL_WIDTH)
      expect(tabs.effectiveWidth()).toBe(RAIL_MIN_PANEL_WIDTH)

      setPreviewWidth(820)
      setContainerWidth(1056)
      setViewportWidth(1100)
      flush()
      expect(tabs.effectiveMaxWidth()).toBe(696)
      expect(tabs.effectiveWidth()).toBe(696)

      setContainerWidth(856)
      setViewportWidth(900)
      flush()
      expect(tabs.effectiveMaxWidth()).toBe(496)
      expect(tabs.effectiveMinWidth()).toBe(496)
      expect(tabs.effectiveWidth()).toBe(496)

      setSidePanelOpen(false)
      flush()
      expect(tabs.effectiveMinWidth()).toBe(PREVIEW_MIN)
      expect(tabs.showResizeHandle()).toBe(false)
    } finally {
      dispose()
    }
  })
})

describe('useWorkbenchLayout resizePreview', () => {
  it('moves cleanly from a rail-clamped floor and avoids redundant persists', () => {
    const setPref = vi.fn(async () => undefined)
    Object.assign(window, {
      openpi: {
        getPref: vi.fn(async () => null),
        setPref,
      },
    })

    let dispose = () => {}
    const layout = createRoot((d) => {
      dispose = d
      return useWorkbenchLayout()
    })
    try {
      expect(layout.previewWidth()).toBe(480)

      // Narrowing while saved width is below the active rail floor is a no-op.
      layout.resizePreview(16, RAIL_MIN_PANEL_WIDTH)
      flush()
      expect(layout.previewWidth()).toBe(480)
      expect(setPref).not.toHaveBeenCalled()

      // Zero delta is a no-op.
      layout.resizePreview(0, RAIL_MIN_PANEL_WIDTH)
      flush()
      expect(setPref).not.toHaveBeenCalled()

      // Widening from the rail floor starts from 640 immediately.
      layout.resizePreview(-16, RAIL_MIN_PANEL_WIDTH)
      flush()
      expect(layout.previewWidth()).toBe(656)
      expect(setPref).toHaveBeenLastCalledWith('panel.side_panel_width', '656')

      // Narrowing stops at the rail floor.
      layout.resizePreview(32, RAIL_MIN_PANEL_WIDTH)
      flush()
      expect(layout.previewWidth()).toBe(RAIL_MIN_PANEL_WIDTH)
      expect(setPref).toHaveBeenLastCalledWith('panel.side_panel_width', '640')

      // Boundary clamps skip redundant setPref calls once already at min/max.
      layout.resizePreview(1000)
      flush()
      expect(layout.previewWidth()).toBe(PREVIEW_MIN)
      const callsAtMin = setPref.mock.calls.length
      layout.resizePreview(16)
      flush()
      expect(layout.previewWidth()).toBe(PREVIEW_MIN)
      expect(setPref).toHaveBeenCalledTimes(callsAtMin)

      layout.resizePreview(-2000)
      flush()
      expect(PREVIEW_MAX).toBe(820)
      expect(layout.previewWidth()).toBe(PREVIEW_MAX)
      const callsAtMax = setPref.mock.calls.length
      layout.resizePreview(-16)
      flush()
      expect(layout.previewWidth()).toBe(PREVIEW_MAX)
      expect(setPref).toHaveBeenCalledTimes(callsAtMax)

      // Widening while saved width exceeds the active CSS ceiling is a no-op; narrowing steps from 696.
      layout.resizePreview(-16, PREVIEW_MIN, 696)
      flush()
      expect(layout.previewWidth()).toBe(820)
      expect(setPref).toHaveBeenCalledTimes(callsAtMax)

      layout.resizePreview(16, PREVIEW_MIN, 696)
      flush()
      expect(layout.previewWidth()).toBe(680)
      expect(setPref).toHaveBeenLastCalledWith('panel.side_panel_width', '680')

      // Pinned bounds (min === max) ignore both directions.
      const callsBeforePin = setPref.mock.calls.length
      layout.resizePreview(-16, 496, 496)
      layout.resizePreview(16, 496, 496)
      flush()
      expect(layout.previewWidth()).toBe(680)
      expect(setPref).toHaveBeenCalledTimes(callsBeforePin)

      // Non-finite inputs are ignored or fall back safely without persisting NaN.
      layout.resizePreview(Number.NaN, PREVIEW_MIN, 696)
      layout.resizePreview(Number.POSITIVE_INFINITY, PREVIEW_MIN, 696)
      layout.resizePreview(16, Number.NaN, Number.NaN)
      flush()
      expect(layout.previewWidth()).toBe(664)
      expect(setPref).toHaveBeenLastCalledWith('panel.side_panel_width', '664')
    } finally {
      dispose()
    }
  })
})
