import { createSignal, createTrackedEffect, createUniqueId, onCleanup, Show } from 'solid-js'
import { useOverlayRegistration } from '../lib/overlayState'

interface Props {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

function supportsClosedBy(): boolean {
  return typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype
}

function isOutsideDialog(el: HTMLDialogElement, event: PointerEvent): boolean {
  const rect = el.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

function closeDialog(el: HTMLDialogElement): void {
  if ('close' in HTMLDialogElement.prototype) {
    el.close()
  } else {
    el.removeAttribute('open')
  }
}

export function ConfirmDialog(props: Props) {
  useOverlayRegistration(() => props.open)
  const [dialogEl, setDialogEl] = createSignal<HTMLDialogElement | undefined>(undefined)
  const titleId = createUniqueId()
  const descId = createUniqueId()
  let pointerStartedOutside = false
  let disposed = false

  createTrackedEffect(() => {
    const el = dialogEl()
    if (!el) return
    if (supportsClosedBy()) {
      el.setAttribute('closedby', 'any')
    }
    if (props.open) {
      if (!el.open && el.isConnected) {
        if ('showModal' in HTMLDialogElement.prototype) {
          el.showModal()
        } else {
          el.setAttribute('open', '')
        }
      }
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
      class="confirm-dialog-shell"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClose={(event) => {
        pointerStartedOutside = false
        if (!disposed && !event.currentTarget.open && props.open) props.onCancel()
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
        if (event.button === 0 && isOutsideDialog(event.currentTarget, event)) props.onCancel()
      }}
      onPointerCancel={() => {
        pointerStartedOutside = false
      }}
    >
      <Show when={props.open}>
        <div class="confirm-dialog">
          <div class="confirm-dialog-header">
            <span id={titleId} class="confirm-dialog-title">
              {props.title}
            </span>
          </div>
          <p id={descId} class="confirm-dialog-body">
            {props.message}
          </p>
          <div class="confirm-dialog-footer">
            <button
              type="button"
              autofocus
              class="confirm-dialog-btn confirm-dialog-btn-ghost"
              onClick={props.onCancel}
            >
              {props.cancelLabel ?? 'Cancel'}
            </button>
            <button
              type="button"
              class="confirm-dialog-btn confirm-dialog-btn-danger"
              onClick={props.onConfirm}
            >
              {props.confirmLabel ?? 'Delete'}
            </button>
          </div>
        </div>
      </Show>
    </dialog>
  )
}
