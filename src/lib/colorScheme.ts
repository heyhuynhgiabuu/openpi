import { type Accessor, createSignal, onCleanup } from 'solid-js'

export type ResolvedColorScheme = 'light' | 'dark'

/** Read the currently active color scheme from `<html data-color-scheme>` or system preference. */
export function getActiveColorScheme(): ResolvedColorScheme {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.colorScheme
    if (attr === 'light' || attr === 'dark') return attr
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  }
  return 'dark'
}

const [sharedScheme, setSharedScheme] = createSignal<ResolvedColorScheme>(getActiveColorScheme())
let subscriberCount = 0
let stopSharedObserver: (() => void) | null = null

function startSharedObserver(): void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  const sync = () => setSharedScheme(getActiveColorScheme())
  const observer = new MutationObserver(sync)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-color-scheme'],
  })
  const mql =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
  mql?.addEventListener('change', sync)
  stopSharedObserver = () => {
    observer.disconnect()
    mql?.removeEventListener('change', sync)
    stopSharedObserver = null
  }
  // Sync outside the owned component render scope so theme changes made while
  // subscriberCount was 0 (e.g. cold start) propagate without REACTIVE_WRITE_IN_OWNED_SCOPE.
  queueMicrotask(() => {
    if (subscriberCount > 0) sync()
  })
}

/**
 * Reactive SolidJS accessor backed by a single ref-counted MutationObserver +
 * `prefers-color-scheme` listener so N mounted components share one observer.
 */
export function useColorScheme(): Accessor<ResolvedColorScheme> {
  if (subscriberCount === 0) {
    startSharedObserver()
  }
  subscriberCount += 1
  onCleanup(() => {
    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0) {
      stopSharedObserver?.()
    }
  })
  return sharedScheme
}
