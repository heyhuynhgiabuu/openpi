export function supportsClosedBy(): boolean {
  return typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype
}

export function isOutsideDialog(el: HTMLDialogElement, event: PointerEvent): boolean {
  const rect = el.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

export function closeDialog(el: HTMLDialogElement): void {
  if ('close' in HTMLDialogElement.prototype) {
    el.close()
  } else {
    el.removeAttribute('open')
  }
}

export function showModalDialog(el: HTMLDialogElement): void {
  if ('showModal' in HTMLDialogElement.prototype) {
    el.showModal()
  } else {
    el.setAttribute('open', '')
  }
}
