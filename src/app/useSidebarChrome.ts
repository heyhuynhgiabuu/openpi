/**
 * Sidebar chrome state: persisted width/collapsed prefs plus a never-persisted
 * auto-collapse below 1200px window width or while the side panel is expanded.
 */
import { createSignal, onSettled } from 'solid-js'

export const SIDEBAR_WIDTH_PREF = 'panel.sidebar_width'
export const SIDEBAR_COLLAPSED_PREF = 'panel.sidebar_collapsed'
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 400
export const SIDEBAR_DEFAULT_WIDTH = 260
export const SIDEBAR_RAIL_WIDTH = 44
export const SIDEBAR_AUTO_COLLAPSE_BELOW = 1200

export interface SidebarChromeDeps {
  sidePanelExpanded: () => boolean
}

export function useSidebarChrome(deps: SidebarChromeDeps) {
  const [width, setWidthSignal] = createSignal(SIDEBAR_DEFAULT_WIDTH)
  const [userCollapsed, setUserCollapsed] = createSignal(false)
  const [windowWidth, setWindowWidth] = createSignal(0)

  const autoCollapsed = () =>
    (windowWidth() > 0 && windowWidth() < SIDEBAR_AUTO_COLLAPSE_BELOW) || deps.sidePanelExpanded()
  const collapsed = () => autoCollapsed() || userCollapsed()

  const clampWidth = (value: number) =>
    Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, value))

  const resize = (delta: number) => {
    const next = clampWidth(width() + delta)
    setWidthSignal(next)
    void window.openpi.setPref(SIDEBAR_WIDTH_PREF, String(next))
  }

  const setCollapsed = (next: boolean) => {
    setUserCollapsed(next)
    void window.openpi.setPref(SIDEBAR_COLLAPSED_PREF, next ? 'true' : 'false')
  }
  const toggleCollapsed = () => setCollapsed(!userCollapsed())

  onSettled(() => {
    setWindowWidth(window.innerWidth)
    const onResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    void window.openpi
      .getPref(SIDEBAR_WIDTH_PREF)
      .then((value) => {
        const parsed = value ? parseInt(value, 10) : NaN
        if (!Number.isNaN(parsed)) setWidthSignal(clampWidth(parsed))
      })
      .catch(() => {})
    void window.openpi
      .getPref(SIDEBAR_COLLAPSED_PREF)
      .then((value) => {
        if (value === 'true') setUserCollapsed(true)
      })
      .catch(() => {})
    return () => window.removeEventListener('resize', onResize)
  })

  return { width, collapsed, autoCollapsed, resize, setCollapsed, toggleCollapsed }
}
