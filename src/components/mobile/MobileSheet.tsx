import { X } from '@/lib/icons'
import type { JSX } from '@solidjs/web'
import { createSignal, createTrackedEffect, createUniqueId, onCleanup, Show } from 'solid-js'
import {
  closeDialog,
  isOutsideDialog,
  showModalDialog,
  supportsClosedBy,
} from '../../lib/dialogHelpers'
import { useOverlayRegistration } from '../../lib/overlayState'

export interface MobileSheetProps {
  open: boolean
  title: string
  onClose: () => void
  children: JSX.Element
}

/**
 * Native `<dialog>` modal bottom sheet for MobileShell.
 * Uses `closedby="any"` where supported plus a Safari pointerdown/pointerup outside-click
 * fallback, and relies on `dialog:modal` / `dialog::backdrop` CSS overscroll containment.
 */
export function MobileSheet(props: MobileSheetProps) {
  useOverlayRegistration(() => props.open)
  const [dialogEl, setDialogEl] = createSignal<HTMLDialogElement | undefined>(undefined)
  const titleId = createUniqueId()
  let pointerStartedOutside = false
  let disposed = false

  createTrackedEffect(() => {
    const el = dialogEl()
    if (!el) return
    if (supportsClosedBy()) el.setAttribute('closedby', 'any')
    if (props.open) {
      if (!el.open && el.isConnected) showModalDialog(el)
    } else if (el.open) {
      closeDialog(el)
    }
  })

  onCleanup(() => {
    disposed = true
    const el = dialogEl()
    if (el?.open) closeDialog(el)
  })

  return (
    <dialog
      ref={setDialogEl}
      class="mobile-sheet"
      aria-labelledby={titleId}
      onClose={(event) => {
        pointerStartedOutside = false
        if (!disposed && !event.currentTarget.open && props.open) props.onClose()
      }}
      onKeyDown={(event) => {
        if (props.open) event.stopPropagation()
      }}
      onPointerDown={(event) => {
        if (supportsClosedBy() || !props.open) return
        if (event.button !== 0) {
          pointerStartedOutside = false
          return
        }
        pointerStartedOutside = isOutsideDialog(event.currentTarget, event)
      }}
      onPointerUp={(event) => {
        if (supportsClosedBy() || !props.open || !pointerStartedOutside) return
        pointerStartedOutside = false
        if (event.button === 0 && isOutsideDialog(event.currentTarget, event)) props.onClose()
      }}
      onPointerCancel={() => {
        pointerStartedOutside = false
      }}
    >
      <Show when={props.open}>
        <div class="mobile-sheet-panel">
          <div class="mobile-sheet-handle" aria-hidden="true" />
          <header class="mobile-sheet-header">
            <h2 id={titleId} class="mobile-sheet-title">
              {props.title}
            </h2>
            <button
              type="button"
              class="mobile-icon-btn"
              aria-label="Close"
              onClick={props.onClose}
            >
              <X size={18} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </header>
          <div class="mobile-sheet-body">{props.children}</div>
        </div>
      </Show>
    </dialog>
  )
}
