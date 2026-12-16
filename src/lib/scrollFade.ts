export function updateBottomScrollFade(el: HTMLElement | undefined): void {
  if (!el) return
  const overflows = el.scrollHeight > el.clientHeight + 2
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
  el.classList.toggle('has-bottom-fade', overflows && !atBottom)
}

/**
 * Toggles `.has-bottom-fade` on a bounded scroll container whenever content
 * extends past the visible bottom edge, matching Antigravity's soft fade mask.
 */
export function attachBottomScrollFade(el: HTMLElement): () => void {
  const sync = () => updateBottomScrollFade(el)
  const rafId =
    typeof requestAnimationFrame === 'function' ? requestAnimationFrame(sync) : undefined
  el.addEventListener('scroll', sync, { passive: true })
  let ro: ResizeObserver | undefined
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(sync)
    ro.observe(el)
  }
  sync()
  return () => {
    if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    el.removeEventListener('scroll', sync)
    ro?.disconnect()
  }
}
