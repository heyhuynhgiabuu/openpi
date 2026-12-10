import { createSignal, onSettled } from 'solid-js'

const GIT_PANEL_DEFAULT = 260
const GIT_MIN = 300
const GIT_MAX = 560
const PREVIEW_DEFAULT = 480
const PREVIEW_MIN = 280
const PREVIEW_MAX = 900

export function useWorkbenchLayout() {
  const [gitPanelWidth, setGitPanelWidth] = createSignal(GIT_PANEL_DEFAULT)
  const [previewWidth, setPreviewWidth] = createSignal(PREVIEW_DEFAULT)
  let workbenchRef: HTMLDivElement | undefined

  const setWorkbenchRef = (element: HTMLDivElement) => {
    workbenchRef = element
  }

  onSettled(() => {
    window.openpi
      .getPref('panel.git_panel_width')
      .then((value) => {
        const next = value ? parseInt(value, 10) : NaN
        if (!Number.isNaN(next)) setGitPanelWidth(Math.max(GIT_MIN, Math.min(GIT_MAX, next)))
      })
      .catch(() => {})
  })

  const resizeRightPanel = (delta: number) => {
    setGitPanelWidth((prev) => {
      const next = Math.max(GIT_MIN, Math.min(GIT_MAX, prev - delta))
      void window.openpi.setPref('panel.git_panel_width', String(next))
      return next
    })
  }

  const resizePreview = (delta: number) => {
    setPreviewWidth((prev) => Math.max(PREVIEW_MIN, Math.min(PREVIEW_MAX, prev - delta)))
  }

  return {
    gitPanelWidth,
    previewWidth,
    setWorkbenchRef,
    resizeRightPanel,
    resizePreview,
    getWorkbenchRef: () => workbenchRef,
  }
}
