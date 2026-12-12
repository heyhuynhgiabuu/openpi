/**
 * SessionRowMenu — per-session "…" menu: pin, archive, rename, delete.
 * The menu renders in a Portal so it escapes the scroll container's
 * overflow clipping; it is anchored at the pointer (contextmenu) or the
 * trigger rect. Escape and selection return focus to the row button.
 */
import { Archive, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from '@/lib/icons'
import { createTrackedEffect, Show } from 'solid-js'
import { Portal } from '@solidjs/web'

export interface SessionRowMenuAnchor {
  x: number
  y: number
}

export interface SessionRowMenuProps {
  pinned: boolean
  title: string
  open: boolean
  /** Pointer anchor for contextmenu opens; the trigger rect is the fallback. */
  anchor: SessionRowMenuAnchor | undefined
  onOpenChange: (open: boolean, anchor?: SessionRowMenuAnchor) => void
  /** Focus target when the menu closes — the row button, not the trigger. */
  onRestoreFocus: () => void
  onPin: () => void
  onArchive: () => void
  onRename: () => void
  onDelete: () => void
}

export function SessionRowMenu(props: SessionRowMenuProps) {
  let triggerRef: HTMLButtonElement | undefined
  let menuRef: HTMLDivElement | undefined
  const itemRefs: HTMLButtonElement[] = []

  const close = (restoreFocus: boolean) => {
    props.onOpenChange(false)
    itemRefs.length = 0
    if (restoreFocus) props.onRestoreFocus()
  }

  // Runs when the portaled menu mounts. Measurement and focus hand-off are
  // deferred to a microtask: the ref callback fires before @solidjs/web
  // inserts the node (detached → 0×0 rect), and child item refs may not be
  // populated yet either.
  const onMenuMount = (el: HTMLDivElement) => {
    menuRef = el
    queueMicrotask(() => {
      const point = props.anchor
      const rect = point
        ? { left: point.x, right: point.x, top: point.y, bottom: point.y }
        : triggerRef?.getBoundingClientRect()
      if (rect) {
        const margin = 4
        const size = el.getBoundingClientRect()
        let top = rect.bottom + margin
        if (top + size.height > window.innerHeight - margin) {
          top = Math.max(margin, rect.top - size.height - margin)
        }
        const left = Math.min(
          Math.max(margin, rect.left),
          Math.max(margin, window.innerWidth - size.width - margin)
        )
        el.style.left = `${left}px`
        el.style.top = `${top}px`
      }
      itemRefs.find((item) => item.isConnected)?.focus()
    })
  }

  createTrackedEffect(() => {
    if (!props.open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (menuRef?.contains(target) || triggerRef?.contains(target)) return
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close(true)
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
    close(true)
    fn()
  }

  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Tab') {
      // Tabbing out of the first/last item dismisses the menu — never trap.
      const items = itemRefs.filter((el) => el.isConnected)
      const current = items.findIndex((el) => el === document.activeElement)
      const leaving =
        (!event.shiftKey && current === items.length - 1) || (event.shiftKey && current === 0)
      if (leaving) close(false)
      return
    }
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
    <div class="sidebar-row-menu-wrap">
      <button
        type="button"
        ref={triggerRef}
        class="sidebar-row-menu-trigger"
        tabindex="-1"
        aria-label={`Session options for ${props.title}`}
        aria-haspopup="menu"
        aria-expanded={props.open ? 'true' : 'false'}
        onClick={(event) => {
          event.stopPropagation()
          if (props.open) close(false)
          else props.onOpenChange(true)
        }}
      >
        <MoreHorizontal size={13} />
      </button>
      <Show when={props.open}>
        <Portal>
          <div
            class="sidebar-row-menu"
            role="menu"
            tabindex="-1"
            ref={onMenuMount}
            onKeyDown={onMenuKeyDown}
          >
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
        </Portal>
      </Show>
    </div>
  )
}
