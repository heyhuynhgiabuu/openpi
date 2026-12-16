// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ConfirmDialog } from '../src/components/ConfirmDialog'
import { OPEN_DIALOG_SELECTOR, overlaysOpen } from '../src/lib/overlayState'

function flushMicrotasks(): Promise<void> {
  return Promise.resolve()
}

function mockDialogRect(dialog: HTMLDialogElement): void {
  vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
    left: 300,
    right: 720,
    top: 250,
    bottom: 400,
    width: 420,
    height: 150,
    x: 300,
    y: 250,
    toJSON: () => ({}),
  })
}

function dispatchPointer(
  dialog: HTMLDialogElement,
  type: 'pointerdown' | 'pointerup',
  clientX: number,
  clientY: number,
  button = 0
): void {
  dialog.dispatchEvent(new MouseEvent(type, { bubbles: true, button, clientX, clientY }))
}

describe('ConfirmDialog', () => {
  let originalShowModal: typeof HTMLDialogElement.prototype.showModal | undefined
  let originalClose: typeof HTMLDialogElement.prototype.close | undefined
  let showModalSpy: Mock<(this: HTMLDialogElement) => void>
  let closeSpy: Mock<(this: HTMLDialogElement, returnValue?: string) => void>
  let autofocusMountedAtShowModal = false

  beforeEach(() => {
    autofocusMountedAtShowModal = false
    originalShowModal = HTMLDialogElement.prototype.showModal
    originalClose = HTMLDialogElement.prototype.close
    showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      autofocusMountedAtShowModal = Boolean(this.querySelector('button[autofocus]'))
      this.setAttribute('open', '')
    })
    closeSpy = vi.fn(function (this: HTMLDialogElement, _returnValue?: string) {
      this.removeAttribute('open')
      queueMicrotask(() => this.dispatchEvent(new Event('close')))
    })
    HTMLDialogElement.prototype.showModal = showModalSpy
    HTMLDialogElement.prototype.close = closeSpy
  })

  afterEach(() => {
    if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    if (originalClose) HTMLDialogElement.prototype.close = originalClose
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })

  it('calls showModal after mounting autofocus Cancel, tracks overlaysOpen, and matches OPEN_DIALOG_SELECTOR', async () => {
    const [open, setOpen] = createSignal(false)
    const { container, getByRole, queryByText } = render(() => (
      <ConfirmDialog
        open={open()}
        title="Delete session?"
        message='This will move "Untitled session" to the OS trash.'
        confirmLabel="Delete"
        onConfirm={vi.fn()}
        onCancel={() => setOpen(false)}
      />
    ))

    const dialog = container.querySelector('dialog.confirm-dialog-shell')
    expect(dialog).toBeInstanceOf(HTMLDialogElement)
    expect(showModalSpy).not.toHaveBeenCalled()
    expect(queryByText('Delete session?')).toBeNull()
    expect(overlaysOpen()).toBe(false)
    expect(document.querySelector(OPEN_DIALOG_SELECTOR)).toBeNull()

    setOpen(true)
    flush()

    expect(showModalSpy).toHaveBeenCalledTimes(1)
    expect(autofocusMountedAtShowModal).toBe(true)
    expect(overlaysOpen()).toBe(true)
    expect(document.querySelector(OPEN_DIALOG_SELECTOR)).toBe(dialog)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)
    const labelledBy = dialog?.getAttribute('aria-labelledby')
    const describedBy = dialog?.getAttribute('aria-describedby')
    expect(labelledBy && document.getElementById(labelledBy)?.textContent).toBe('Delete session?')
    expect(describedBy && document.getElementById(describedBy)?.textContent).toContain('OS trash')

    const cancelBtn = getByRole('button', { name: 'Cancel' })
    const deleteBtn = getByRole('button', { name: 'Delete' })
    expect(cancelBtn.hasAttribute('autofocus')).toBe(true)
    expect(deleteBtn.hasAttribute('autofocus')).toBe(false)

    fireEvent.click(cancelBtn)
    flush()
    await flushMicrotasks()
    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(overlaysOpen()).toBe(false)
    expect(document.querySelector(OPEN_DIALOG_SELECTOR)).toBeNull()
  })

  it('does not call onCancel on confirm, rapid reopen with stale async close, or unmount while open', async () => {
    const [open, setOpen] = createSignal(true)
    const onConfirm = vi.fn(() => setOpen(false))
    const onCancel = vi.fn(() => setOpen(false))
    const { getByRole, unmount } = render(() => (
      <ConfirmDialog
        open={open()}
        title="Delete session?"
        message="Move to trash."
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    ))

    // Confirm closes cleanly without invoking onCancel after async close fires.
    fireEvent.click(getByRole('button', { name: 'Delete' }))
    flush()
    await flushMicrotasks()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()

    // Rapid true -> false -> true before queued async close task runs must NOT cancel reopened dialog.
    setOpen(true)
    flush()
    setOpen(false)
    flush()
    setOpen(true)
    flush()
    await flushMicrotasks()
    expect(open()).toBe(true)
    expect(onCancel).not.toHaveBeenCalled()

    // Unmounting while open closes dialog cleanly and never invokes onCancel.
    unmount()
    await flushMicrotasks()
    flush()
    expect(onCancel).not.toHaveBeenCalled()
    expect(overlaysOpen()).toBe(false)
  })

  it('stops Escape keydown bubbling to window without calling preventDefault', () => {
    const windowKeydown = vi.fn()
    window.addEventListener('keydown', windowKeydown)
    try {
      const { getByRole } = render(() => (
        <ConfirmDialog
          open={true}
          title="Delete session?"
          message="Move to trash."
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      ))
      const cancelBtn = getByRole('button', { name: 'Cancel' })
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      cancelBtn.dispatchEvent(event)
      expect(windowKeydown).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(false)
    } finally {
      window.removeEventListener('keydown', windowKeydown)
    }
  })

  it('uses native closedby="any" and suppresses pointer fallback when closedBy is supported', () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'closedBy', {
      configurable: true,
      writable: true,
      value: 'none',
    })
    try {
      const [open, setOpen] = createSignal(true)
      const onCancel = vi.fn(() => setOpen(false))
      const { container } = render(() => (
        <ConfirmDialog
          open={open()}
          title="Delete session?"
          message="Move to trash."
          onConfirm={vi.fn()}
          onCancel={onCancel}
        />
      ))
      const dialog = container.querySelector('dialog.confirm-dialog-shell')
      expect(dialog).toBeInstanceOf(HTMLDialogElement)
      if (!(dialog instanceof HTMLDialogElement)) return
      mockDialogRect(dialog)

      expect(dialog.getAttribute('closedby')).toBe('any')
      // Pointer fallback is suppressed when browser natively supports closedBy.
      dispatchPointer(dialog, 'pointerdown', 50, 50)
      dispatchPointer(dialog, 'pointerup', 50, 50)
      expect(onCancel).not.toHaveBeenCalled()

      // Native close event (from Esc or closedby="any") notifies onCancel once.
      dialog.removeAttribute('open')
      dialog.dispatchEvent(new Event('close'))
      expect(onCancel).toHaveBeenCalledTimes(1)
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'closedBy')
    }
  })

  it('pointer-bounds fallback requires primary press and release outside the dialog', () => {
    const [open, setOpen] = createSignal(true)
    const onCancel = vi.fn(() => setOpen(false))
    const { container } = render(() => (
      <ConfirmDialog
        open={open()}
        title="Delete session?"
        message="Move to trash."
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    ))

    const dialog = container.querySelector('dialog.confirm-dialog-shell')
    expect(dialog).toBeInstanceOf(HTMLDialogElement)
    if (!(dialog instanceof HTMLDialogElement)) return
    mockDialogRect(dialog)

    // Dragging from inside to outside must NOT close.
    dispatchPointer(dialog, 'pointerdown', 400, 300, 0)
    dispatchPointer(dialog, 'pointerup', 50, 50, 0)
    expect(onCancel).not.toHaveBeenCalled()

    // Non-primary pointerup after stray primary press outside must NOT close.
    dispatchPointer(dialog, 'pointerdown', 50, 50, 0)
    dispatchPointer(dialog, 'pointerup', 50, 50, 2)
    expect(onCancel).not.toHaveBeenCalled()

    // Primary press and release outside closes cleanly.
    dispatchPointer(dialog, 'pointerdown', 50, 50, 0)
    dispatchPointer(dialog, 'pointerup', 50, 50, 0)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('keeps native modal centering, backdrop overscroll containment, wrapping, and danger tokens in CSS', () => {
    const css = fs.readFileSync(path.resolve('src/styles/overlays.css'), 'utf8')
    const shellBlock = /dialog\.confirm-dialog-shell\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const modalBlock = /dialog\.confirm-dialog-shell:modal\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const backdropBlock =
      /dialog\.confirm-dialog-shell::backdrop\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const titleBlock = /\.confirm-dialog-title\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const bodyBlock = /\.confirm-dialog-body\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    const dangerBlock = /\.confirm-dialog-btn-danger\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''

    expect(shellBlock).not.toBe('')
    expect(shellBlock).not.toMatch(/\bdisplay\s*:/)
    expect(modalBlock).toMatch(/margin:\s*auto\s*;/)
    expect(modalBlock).toMatch(/overscroll-behavior:\s*contain\s*;/)
    expect(backdropBlock).toMatch(/overflow:\s*hidden\s*;/)
    expect(backdropBlock).toMatch(/overscroll-behavior:\s*contain\s*;/)
    expect(backdropBlock).toMatch(/-webkit-app-region:\s*no-drag\s*;/)
    expect(titleBlock).toMatch(/overflow-wrap:\s*anywhere\s*;/)
    expect(bodyBlock).toMatch(/overflow-wrap:\s*anywhere\s*;/)
    expect(dangerBlock).toMatch(/background:\s*var\(--error-soft\)\s*;/)
    expect(dangerBlock).toMatch(/color:\s*var\(--danger\)\s*;/)
    expect(dangerBlock).not.toMatch(/color:\s*#fff/i)
  })
})
