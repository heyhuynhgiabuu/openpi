/**
 * overlayState.ts — shared "is anything modal occluding the DOM" signal.
 * Native layers (the Browser WebContentsView) paint over the DOM, so the
 * Browser tab hides its view while any overlay is open. Each overlay seam
 * registers via useOverlayRegistration; consumers read overlaysOpen().
 */
import { createSignal, createTrackedEffect, onCleanup } from 'solid-js'

export const OPEN_DIALOG_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"][aria-modal="true"], [aria-modal="true"], .customizations-modal'

const [overlayCount, setOverlayCount] = createSignal(0)

export function overlaysOpen(): boolean {
  return overlayCount() > 0
}

export function overlayDepth(): number {
  return overlayCount()
}

/**
 * Track an overlay's open lifetime. Call once at the seam component's top
 * level with an accessor that is true while the overlay is on screen.
 */
export function useOverlayRegistration(open: () => boolean): void {
  let held = false
  createTrackedEffect(() => {
    const isOpen = open()
    if (isOpen && !held) {
      held = true
      setOverlayCount((n) => n + 1)
    } else if (!isOpen && held) {
      held = false
      setOverlayCount((n) => n - 1)
    }
  })
  onCleanup(() => {
    // Signal writes inside disposal throw REACTIVE_WRITE_IN_OWNED_SCOPE in
    // dev — escape to a microtask so the decrement lands after cleanup.
    if (held) {
      held = false
      queueMicrotask(() => setOverlayCount((n) => n - 1))
    }
  })
}
