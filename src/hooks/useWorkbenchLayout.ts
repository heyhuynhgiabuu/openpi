import { createSignal, onSettled } from 'solid-js'

const PREVIEW_DEFAULT = 480
export const PREVIEW_MIN = 320
export const PREVIEW_MAX = 820
export const PREVIEW_MAX_VIEWPORT_RATIO = 0.64
export const CONVERSATION_MIN_WIDTH = 360
const SIDE_PANEL_WIDTH_PREF = 'panel.side_panel_width'

export function computePreviewMaxWidth(containerWidth: number, viewportWidth: number): number {
  const hasContainer = Number.isFinite(containerWidth) && containerWidth > 0
  const hasViewport = Number.isFinite(viewportWidth) && viewportWidth > 0
  const cssMin = hasContainer ? Math.min(PREVIEW_MIN, Math.floor(containerWidth)) : PREVIEW_MIN
  let cap = PREVIEW_MAX
  if (hasViewport) cap = Math.min(cap, Math.floor(viewportWidth * PREVIEW_MAX_VIEWPORT_RATIO))
  if (hasContainer) cap = Math.min(cap, Math.floor(containerWidth - CONVERSATION_MIN_WIDTH))
  return Math.max(cssMin, cap)
}

export function useWorkbenchLayout() {
  const [previewWidth, setPreviewWidth] = createSignal(PREVIEW_DEFAULT)
  let workbenchRef: HTMLDivElement | undefined

  const setWorkbenchRef = (element: HTMLDivElement) => {
    workbenchRef = element
  }

  onSettled(() => {
    window.openpi
      .getPref(SIDE_PANEL_WIDTH_PREF)
      .then((value) => {
        const next = value ? parseInt(value, 10) : NaN
        if (!Number.isNaN(next)) {
          setPreviewWidth(Math.max(PREVIEW_MIN, Math.min(PREVIEW_MAX, next)))
        }
      })
      .catch(() => {})
  })

  const resizePreview = (delta: number, minWidth = PREVIEW_MIN, maxWidth = PREVIEW_MAX) => {
    if (!Number.isFinite(delta) || delta === 0) return
    const safeMax = Number.isFinite(maxWidth)
      ? Math.min(PREVIEW_MAX, Math.max(0, Math.floor(maxWidth)))
      : PREVIEW_MAX
    const safeMin = Number.isFinite(minWidth)
      ? Math.min(safeMax, Math.max(0, Math.floor(minWidth)))
      : Math.min(PREVIEW_MIN, safeMax)
    if (safeMin >= safeMax) return
    setPreviewWidth((prev) => {
      if (delta > 0 && prev <= safeMin) return prev
      if (delta < 0 && prev >= safeMax) return prev
      const base = Math.min(safeMax, Math.max(safeMin, prev))
      const next = Math.max(safeMin, Math.min(safeMax, base - delta))
      if (next === prev) return prev
      void window.openpi.setPref(SIDE_PANEL_WIDTH_PREF, String(next))
      return next
    })
  }

  return {
    previewWidth,
    setWorkbenchRef,
    resizePreview,
    getWorkbenchRef: () => workbenchRef,
  }
}
