/**
 * SessionRowMenu — per-session "…" menu: pin, archive, rename, delete.
 * Follows the TopBarMoreMenu outside-pointer / Escape pattern.
 */
import { Archive, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from '@/lib/icons'
import { createSignal, createTrackedEffect, Show } from 'solid-js'

export interface SessionRowMenuProps {
  pinned: boolean
  title: string
  onPin: () => void
  onArchive: () => void
  onRename: () => void
  onDelete: () => void
}

export function SessionRowMenu(props: SessionRowMenuProps) {
  const [open, setOpen] = createSignal(false)
  let wrapRef: HTMLDivElement | undefined
  let triggerRef: HTMLButtonElement | undefined
  const itemRefs: HTMLButtonElement[] = []

  createTrackedEffect(() => {
    if (!open()) return
    // Opening the menu hands keyboard control to the first item; Escape or
    // selection hands it back to the trigger. Refs accumulate across mounts,
    // so always pick the first still-attached item.
    const first = itemRefs.find((el) => el.isConnected)
    if (first) queueMicrotask(() => first.focus())
    const onPointerDown = (event: PointerEvent) => {
      // SAFETY: pointer-event targets are always DOM Nodes.
      if (wrapRef && !wrapRef.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  })

  const runAndClose = (fn: () => void) => {
    setOpen(false)
    fn()
    triggerRef?.focus()
  }

  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    event.stopPropagation()
    const items = itemRefs.filter((el) => el.isConnected)
    const current = items.findIndex((el) => el === document.activeElement)
    const next =
      event.key === 'ArrowDown'
        ? (current + 1) % items.length
        : (current - 1 + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <div class="sidebar-row-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={triggerRef}
        class="sidebar-row-menu-trigger"
        tabindex="-1"
        aria-label={`Session options for ${props.title}`}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((v) => !v)
        }}
      >
        <MoreHorizontal size={13} />
      </button>
      <Show when={open()}>
        <div class="sidebar-row-menu" role="menu" onKeyDown={onMenuKeyDown}>
          <button
            type="button"
            role="menuitem"
            class="sidebar-row-menu-item"
            ref={(el) => itemRefs.push(el)}
            onClick={() => runAndClose(props.onPin)}
          >
            {props.pinned ? <PinOff size={13} /> : <Pin size={13} />}
            {props.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            role="menuitem"
            class="sidebar-row-menu-item"
            ref={(el) => itemRefs.push(el)}
            onClick={() => runAndClose(props.onRename)}
          >
            <Pencil size={13} />
            Rename
          </button>
          <button
            type="button"
            role="menuitem"
            class="sidebar-row-menu-item"
            ref={(el) => itemRefs.push(el)}
            onClick={() => runAndClose(props.onArchive)}
          >
            <Archive size={13} />
            Archive
          </button>
          <button
            type="button"
            role="menuitem"
            class="sidebar-row-menu-item is-danger"
            ref={(el) => itemRefs.push(el)}
            onClick={() => runAndClose(props.onDelete)}
          >
            <Trash2 size={13} />
            Delete
          </button>
        </div>
      </Show>
    </div>
  )
}
