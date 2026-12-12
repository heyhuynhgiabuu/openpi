/**
 * useBrowserBounds.ts — keep the guest WebContentsView aligned to the tab's
 * placeholder region. Sends CSS-px integer bounds relative to the window
 * content area; rAF-throttled; pushes visible:false when the view should be
 * hidden (tab inactive, overlay open, unmounting).
 */
import { createTrackedEffect, onCleanup } from 'solid-js'

interface BoundsTarget {
  el: () => HTMLElement | undefined
  visible: () => boolean
}

export function useBrowserBounds(target: BoundsTarget): void {
  let observer: ResizeObserver | null = null
  let raf = 0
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

  const attach = () => {
    const el = target.el()
    if (!el || observer) return
    observer = new ResizeObserver(schedule)
    observer.observe(el)
    schedule()
  }

  // The panel mounts lazily; retry attachment until the element exists.
  const tryAttach = window.setInterval(() => {
    if (observer) {
      window.clearInterval(tryAttach)
      return
    }
    attach()
  }, 100)

  const onResize = () => schedule()
  window.addEventListener('resize', onResize)

  // Visibility flips (tab inactive, overlay open) must push immediately —
  // they don't come through ResizeObserver.
  createTrackedEffect(() => {
    target.visible()
    schedule()
  })

  onCleanup(() => {
    window.clearInterval(tryAttach)
    window.removeEventListener('resize', onResize)
    observer?.disconnect()
    if (raf !== 0) cancelAnimationFrame(raf)
    window.openpi.browser.browserSetBounds({ x: 0, y: 0, width: 0, height: 0, visible: false })
  })
}
