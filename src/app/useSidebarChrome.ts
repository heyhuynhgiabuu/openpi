/**
 * Sidebar chrome state: persisted width/collapsed prefs plus a never-persisted
 * auto-collapse below 1200px window width or while the side panel is expanded.
 *
 * While auto-collapsed, toggling flips a session-only `expandOverride` instead
 * of the persisted flag — it expands as a normal column over the auto rule and
 * resets the moment the auto condition ends.
 */
import { createSignal, createTrackedEffect, onSettled } from 'solid-js'

export const SIDEBAR_WIDTH_PREF = 'panel.sidebar_width'
export const SIDEBAR_COLLAPSED_PREF = 'panel.sidebar_collapsed'
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 400
export const SIDEBAR_DEFAULT_WIDTH = 260
export const SIDEBAR_RAIL_WIDTH = 44
export const SIDEBAR_AUTO_COLLAPSE_BELOW = 1200

export interface SidebarChromeDeps {
  sidePanelExpanded: () => boolean
  /** Optional veto (e.g. the Homescreen overlay is open) — toggle no-ops. */
  toggleBlocked?: () => boolean
}

export function useSidebarChrome(deps: SidebarChromeDeps) {
  const [width, setWidthSignal] = createSignal(SIDEBAR_DEFAULT_WIDTH)
  const [userCollapsed, setUserCollapsed] = createSignal(false)
  const [expandOverride, setExpandOverride] = createSignal(false)
  const [windowWidth, setWindowWidth] = createSignal(0)

  const autoCollapsed = () =>
    (windowWidth() > 0 && windowWidth() < SIDEBAR_AUTO_COLLAPSE_BELOW) || deps.sidePanelExpanded()
  const collapsed = () => (autoCollapsed() ? !expandOverride() : userCollapsed())

  // The override only exists over the auto rule — once it lifts, the persisted
  // user state decides again.
  createTrackedEffect(() => {
    if (!autoCollapsed()) setExpandOverride(false)
  })

  const clampWidth = (value: number) =>
    Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, value))

  const resize = (delta: number) => {
    setWidthSignal(clampWidth(width() + delta))
  }
  /** Called once on drag end — the only place the width is persisted. */
  const persistWidth = () => {
    void window.openpi.setPref(SIDEBAR_WIDTH_PREF, String(width()))
  }

  const setCollapsed = (next: boolean) => {
    setUserCollapsed(next)
    void window.openpi.setPref(SIDEBAR_COLLAPSED_PREF, next ? 'true' : 'false')
  }
  const toggleCollapsed = () => {
    if (deps.toggleBlocked?.()) return
    if (autoCollapsed()) {
      setExpandOverride((v) => !v)
      return
    }
    setCollapsed(!userCollapsed())
  }
  /** Unconditional expand — events like /resume need the list visible regardless of how it collapsed. */
  const expand = () => {
    if (autoCollapsed()) {
      setExpandOverride(true)
      return
    }
    setCollapsed(false)
  }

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

  return {
    width,
    collapsed,
    autoCollapsed,
    resize,
    persistWidth,
    setCollapsed,
    toggleCollapsed,
    expand,
  }
}
