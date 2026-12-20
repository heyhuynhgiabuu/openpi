import { createSignal, onSettled } from 'solid-js'

const PREVIEW_DEFAULT = 480
export const PREVIEW_MIN = 320
export const PREVIEW_MAX = 960
const SIDE_PANEL_WIDTH_PREF = 'panel.side_panel_width'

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

  const resizePreview = (delta: number, minWidth = PREVIEW_MIN) => {
    if (delta === 0) return
    const effectiveMin = Math.min(PREVIEW_MAX, Math.max(PREVIEW_MIN, minWidth))
    setPreviewWidth((prev) => {
      if (delta > 0 && prev <= effectiveMin) return prev
      const base = Math.max(effectiveMin, prev)
      const next = Math.max(effectiveMin, Math.min(PREVIEW_MAX, base - delta))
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
