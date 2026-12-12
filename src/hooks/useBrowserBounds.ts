/**
 * useBrowserBounds.ts — keep the guest WebContentsView aligned to the tab's
 * placeholder region. Sends CSS-px integer bounds relative to the window
 * content area; pushes visible:false when the view should be hidden (tab
 * inactive, overlay open, unmounting).
 */
import { createTrackedEffect, onCleanup } from 'solid-js'

interface BoundsTarget {
  /** Signal-backed accessor — becomes defined when the placeholder mounts. */
  el: () => HTMLElement | undefined
  visible: () => boolean
}

export function useBrowserBounds(target: BoundsTarget): void {
  let observer: ResizeObserver | null = null
  let raf = 0
  let pollRaf = 0
  let lastSent = ''

  const send = () => {
    raf = 0
    const el = target.el()
    if (!el) return
    const rect = el.getBoundingClientRect()
    const payload = {
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(0, Math.round(rect.width)),
      height: Math.max(0, Math.round(rect.height)),
      visible: target.visible(),
    }
    const key = `${payload.x},${payload.y},${payload.width},${payload.height},${payload.visible}`
    if (key === lastSent) return
    lastSent = key
    window.openpi.browser.browserSetBounds(payload)
  }

  const schedule = () => {
    if (raf === 0) raf = requestAnimationFrame(send)
  }

  // Attach/detach the observer as the placeholder signal resolves/changes.
  createTrackedEffect(() => {
    const el = target.el()
    observer?.disconnect()
    observer = null
    if (el) {
      observer = new ResizeObserver(schedule)
      observer.observe(el)
      schedule()
    }
  })

  // Position changes without size changes (sidebar collapse, sibling panel
  // drags) don't hit ResizeObserver — poll every frame while visible.
  createTrackedEffect(() => {
    if (!target.visible()) return
    const poll = () => {
      send()
      pollRaf = requestAnimationFrame(poll)
    }
    pollRaf = requestAnimationFrame(poll)
    // createTrackedEffect takes a returned cleanup (onCleanup is forbidden
    // in this scope) — runs before the next re-execution and on dispose.
    return () => {
      if (pollRaf !== 0) cancelAnimationFrame(pollRaf)
      pollRaf = 0
    }
  })

  // Visibility flips (tab inactive, overlay open) must push immediately.
  createTrackedEffect(() => {
    target.visible()
    schedule()
  })

  const onResize = () => schedule()
  window.addEventListener('resize', onResize)

  onCleanup(() => {
    window.removeEventListener('resize', onResize)
    observer?.disconnect()
    if (raf !== 0) cancelAnimationFrame(raf)
    if (pollRaf !== 0) cancelAnimationFrame(pollRaf)
    window.openpi.browser.browserSetBounds({ x: 0, y: 0, width: 0, height: 0, visible: false })
  })
}
