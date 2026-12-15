import { createSignal, createTrackedEffect } from 'solid-js'

function getToolbarItems(bar: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    bar.querySelectorAll<HTMLButtonElement>(':scope > button, :scope > .topbar-more-wrap > button')
  )
}

function syncRovingTabIndex(items: HTMLButtonElement[], active?: HTMLButtonElement): void {
  if (items.length === 0) return
  const target =
    active && items.includes(active)
      ? active
      : (items.find((item) => item.tabIndex === 0) ?? items[0])
  for (const item of items) {
    item.tabIndex = item === target ? 0 : -1
  }
}

export function useToolbarFocus() {
  const [toolbarEl, setToolbarEl] = createSignal<HTMLElement | undefined>(undefined)

  const setToolbarRef = (el: HTMLElement | undefined) => {
    if (el) el.setAttribute('focusgroup', 'toolbar wrap')
    setToolbarEl(el)
  }

  createTrackedEffect(() => {
    const bar = toolbarEl()
    if (!bar || 'focusGroup' in HTMLElement.prototype) return

    syncRovingTabIndex(getToolbarItems(bar))

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLButtonElement)) return
      const items = getToolbarItems(bar)
      if (items.includes(target)) syncRovingTabIndex(items, target)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.closest('[role="menu"]')) return
      const items = getToolbarItems(bar)
      const currentIdx = target instanceof HTMLButtonElement ? items.indexOf(target) : -1
      if (currentIdx === -1 || items.length === 0) return

      const rtl = getComputedStyle(bar).direction === 'rtl'
      let nextIdx = -1
      if (event.key === 'ArrowRight') {
        nextIdx = (currentIdx + (rtl ? -1 : 1) + items.length) % items.length
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (currentIdx + (rtl ? 1 : -1) + items.length) % items.length
      } else if (event.key === 'Home') {
        nextIdx = 0
      } else if (event.key === 'End') {
        nextIdx = items.length - 1
      }
      if (nextIdx === -1) return

      event.preventDefault()
      const next = items[nextIdx]
      if (!next) return
      syncRovingTabIndex(items, next)
      next.focus()
    }

    bar.addEventListener('focusin', onFocusIn)
    bar.addEventListener('keydown', onKeyDown)
    return () => {
      bar.removeEventListener('focusin', onFocusIn)
      bar.removeEventListener('keydown', onKeyDown)
    }
  })

  return { setToolbarRef }
}
