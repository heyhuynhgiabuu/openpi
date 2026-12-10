import { createSignal, onSettled } from 'solid-js'

const PREVIEW_DEFAULT = 480
const PREVIEW_MIN = 320
const PREVIEW_MAX = 960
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

  const resizePreview = (delta: number) => {
    setPreviewWidth((prev) => {
      const next = Math.max(PREVIEW_MIN, Math.min(PREVIEW_MAX, prev - delta))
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
