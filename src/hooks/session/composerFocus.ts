import { OPEN_DIALOG_SELECTOR } from '../../lib/overlayState'

/**
 * Keeps composer focus synchronous across session-tab switches and Homescreen
 * exits so keystrokes typed right after clicking a tab are never dropped.
 */
export function createComposerFocusController(
  getTextarea: () => HTMLTextAreaElement | undefined,
  setTextarea: (el: HTMLTextAreaElement) => void
) {
  let pendingFocus = false

  const isCoarsePointer = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches

  const canAutoFocus = () => !isCoarsePointer() && !document.querySelector(OPEN_DIALOG_SELECTOR)

  const focusNow = (el: HTMLTextAreaElement | undefined): boolean => {
    if (!el || !el.isConnected || !canAutoFocus()) return false
    if (document.activeElement !== el) el.focus()
    return true
  }

  const focusComposer = () => {
    if (!canAutoFocus()) return
    if (focusNow(getTextarea())) {
      pendingFocus = false
      return
    }
    pendingFocus = true
  }

  const setTextareaRef = (el: HTMLTextAreaElement) => {
    setTextarea(el)
    if (!pendingFocus) return
    if (focusNow(el)) {
      pendingFocus = false
      return
    }
    queueMicrotask(() => {
      if (pendingFocus && getTextarea() === el && focusNow(el)) pendingFocus = false
    })
  }

  return { focusComposer, setTextareaRef }
}
