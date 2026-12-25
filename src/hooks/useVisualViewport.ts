import { createSignal, onCleanup, onSettled } from 'solid-js'

export interface VisualViewportMetrics {
  readonly height: number
  readonly offsetTop: number
  readonly keyboardInset: number
  readonly keyboardOpen: boolean
}

const KEYBOARD_OPEN_THRESHOLD_PX = 100

function readViewportMetrics(): VisualViewportMetrics {
  if (typeof window === 'undefined') {
    return { height: 0, offsetTop: 0, keyboardInset: 0, keyboardOpen: false }
  }
  const vv = window.visualViewport
  const innerHeight = Math.max(0, window.innerHeight)
  const rawHeight = vv ? vv.height : innerHeight
  const rawOffsetTop = vv ? vv.offsetTop : 0
  const rawScale = vv?.scale ?? 1
  const height = Math.max(0, Math.round(rawHeight))
  const offsetTop = Math.max(0, Math.round(rawOffsetTop))
  const keyboardInset = Math.max(0, Math.round(innerHeight - rawHeight - rawOffsetTop))
  // Compare layout innerHeight vs visualViewport height (independent of iOS Safari offsetTop pan)
  // while ignoring pinch-zoom (scale > 1.05).
  const keyboardOpen =
    rawScale <= 1.05 && Math.round(innerHeight - rawHeight) > KEYBOARD_OPEN_THRESHOLD_PX
  return {
    height,
    offsetTop,
    keyboardInset,
    keyboardOpen,
  }
}

function applyRootMetrics(metrics: VisualViewportMetrics): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.style.setProperty('--mobile-vv-height', `${metrics.height}px`)
  root.style.setProperty('--mobile-vv-offset-top', `${metrics.offsetTop}px`)
  root.style.setProperty('--mobile-kb-inset', `${metrics.keyboardInset}px`)
  root.dataset.keyboardOpen = metrics.keyboardOpen ? 'true' : 'false'
}

function clearRootMetrics(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.style.removeProperty('--mobile-vv-height')
  root.style.removeProperty('--mobile-vv-offset-top')
  root.style.removeProperty('--mobile-kb-inset')
  delete root.dataset.keyboardOpen
}

/**
 * Syncs `window.visualViewport` geometry onto `:root` CSS custom properties so mobile shells,
 * bottom docks, and fixed modals stay anchored above the iOS software keyboard without locking
 * `<html>`/`<body>` overflow. Cleans up all `:root` attributes when unmounted (desktop > 768px).
 */
export function useVisualViewport(): () => VisualViewportMetrics {
  const [metrics, setMetrics] = createSignal<VisualViewportMetrics>(readViewportMetrics())
  let rafId: number | null = null
  let scheduled = false

  const syncNow = () => {
    scheduled = false
    rafId = null
    const next = readViewportMetrics()
    setMetrics(next)
    applyRootMetrics(next)
  }

  const scheduleSync = () => {
    if (typeof requestAnimationFrame !== 'function') {
      syncNow()
      return
    }
    if (scheduled) return
    scheduled = true
    const id = requestAnimationFrame(syncNow)
    if (scheduled) rafId = id
  }

  onSettled(() => {
    syncNow()
    const vv = window.visualViewport
    vv?.addEventListener('resize', scheduleSync)
    vv?.addEventListener('scroll', scheduleSync)
    window.addEventListener('resize', scheduleSync)
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      scheduled = false
      rafId = null
      vv?.removeEventListener('resize', scheduleSync)
      vv?.removeEventListener('scroll', scheduleSync)
      window.removeEventListener('resize', scheduleSync)
      clearRootMetrics()
    }
  })

  onCleanup(() => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    scheduled = false
    rafId = null
    clearRootMetrics()
  })

  return metrics
}
