import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { SessionRow } from '../src/components/sidebar/SessionRow'
import type { SessionListItem } from '../src/lib/ipc'

let seq = 0
function session(partial: Partial<SessionListItem> = {}): SessionListItem {
  seq += 1
  return {
    path: `/s/${seq}.jsonl`,
    id: `id${seq}`,
    cwd: '/ws/a',
    workspacePath: '/ws/a',
    workspaceName: 'alpha',
    title: `Session ${seq}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: new Date().toISOString(),
    messageCount: 1,
    firstMessage: '',
    parentSessionPath: null,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0.42,
    entryCount: 1,
    branchCount: 0,
    lastModel: '',
    active: false,
    ...partial,
  }
}

describe('SessionRowMenu', () => {
  it('row menu exposes pin, rename, archive and delete actions', () => {
    const onPin = vi.fn()
    const onDelete = vi.fn()
    const { container } = render(() => (
      <SessionRow
        session={session()}
        active={false}
        pinned={false}
        focused={false}
        onSelect={() => undefined}
        onFocus={() => undefined}
        onKeyDown={() => undefined}
        onPin={onPin}
        onArchive={() => undefined}
        onRename={() => undefined}
        onDelete={onDelete}
      />
    ))
    const trigger = container.querySelector('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    fireEvent.click(trigger)
    flush()
    // The menu is portaled to document.body; earlier tests can leave stale
    // portaled menus — always use the LAST one.
    const lastMenu = () => {
      const all = document.querySelectorAll('.sidebar-row-menu')
      return all[all.length - 1]
    }
    const items = [...lastMenu().querySelectorAll('.sidebar-row-menu-item')].map((el) =>
      el.textContent?.trim()
    )
    expect(items).toEqual(['Pin', 'Rename', 'Archive', 'Delete'])
    const menuItem = (index: number) => {
      const el = lastMenu().querySelectorAll('.sidebar-row-menu-item')[index]
      if (!el) throw new Error(`menu item ${index} not rendered`)
      return el
    }
    fireEvent.click(menuItem(0))
    flush()
    expect(onPin).toHaveBeenCalledTimes(1)
    fireEvent.click(trigger)
    flush()
    fireEvent.click(menuItem(3))
    flush()
    expect(onDelete).toHaveBeenCalledTimes(1)
  })
})

describe('SessionRowMenu a11y', () => {
  function renderMenuRow() {
    return render(() => (
      <SessionRow
        session={session()}
        active={false}
        pinned={false}
        focused={false}
        onSelect={() => undefined}
        onFocus={() => undefined}
        onKeyDown={() => undefined}
        onPin={() => undefined}
        onArchive={() => undefined}
        onRename={() => undefined}
        onDelete={() => undefined}
      />
    ))
  }

  it('opening the menu focuses the first item; arrows cycle; Escape refocuses the row', async () => {
    const { container } = renderMenuRow()
    const trigger = container.querySelector<HTMLButtonElement>('.sidebar-row-menu-trigger')
    const row = container.querySelector<HTMLButtonElement>('.sidebar-session-open')
    if (!trigger) throw new Error('menu trigger not rendered')
    if (!row) throw new Error('row button not rendered')
    expect(trigger.getAttribute('tabindex')).toBe('-1')

    const lastMenu = () => {
      const all = document.querySelectorAll('.sidebar-row-menu')
      return all[all.length - 1]
    }
    fireEvent.click(trigger)
    flush()
    await Promise.resolve()
    const menu = lastMenu()
    if (!menu) throw new Error('menu not rendered')
    const items = menu.querySelectorAll<HTMLButtonElement>('.sidebar-row-menu-item')
    expect(document.activeElement).toBe(items[0])

    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    const second = items[1]
    if (!second) throw new Error('menu item 1 not rendered')
    fireEvent.keyDown(second, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[0])

    fireEvent.keyDown(document, { key: 'Escape' })
    flush()
    expect(menu.isConnected).toBe(false)
    // Focus returns to the ROW button — the trigger stays keyboard-hidden.
    expect(document.activeElement).toBe(row)
  })

  it('renders the portaled menu outside the scroll container', async () => {
    const { container } = render(() => (
      <div class="sidebar-list-scroll">
        <SessionRow
          session={session()}
          active={false}
          pinned={false}
          focused={false}
          onSelect={() => undefined}
          onFocus={() => undefined}
          onKeyDown={() => undefined}
          onPin={() => undefined}
          onArchive={() => undefined}
          onRename={() => undefined}
          onDelete={() => undefined}
        />
      </div>
    ))
    const trigger = container.querySelector('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    fireEvent.click(trigger)
    flush()
    const all = document.querySelectorAll('.sidebar-row-menu')
    const menu = all[all.length - 1]
    if (!menu) throw new Error('menu not rendered')
    expect(menu.closest('.sidebar-list-scroll')).toBeNull()
  })

  it('Shift+F10 and the ContextMenu key open the menu from a focused row', async () => {
    const { container } = renderMenuRow()
    const row = container.querySelector<HTMLButtonElement>('.sidebar-session-open')
    if (!row) throw new Error('row button not rendered')
    row.focus()

    const lastMenu = () => {
      const all = document.querySelectorAll('.sidebar-row-menu')
      return all[all.length - 1]
    }
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true })
    flush()
    await Promise.resolve()
    const m1 = lastMenu()
    expect(m1).not.toBeUndefined()
    expect(document.activeElement).toBe(m1.querySelectorAll('.sidebar-row-menu-item')[0])

    fireEvent.keyDown(document, { key: 'Escape' })
    flush()
    expect(document.activeElement).toBe(row)
    expect(m1.isConnected).toBe(false)

    fireEvent.keyDown(row, { key: 'ContextMenu' })
    flush()
    await Promise.resolve()
    expect(lastMenu().isConnected).toBe(true)
  })

  it('flips above the anchor near the viewport bottom and clamps the right edge', async () => {
    // Report a real size only once the node is connected — the ref callback
    // must not measure the detached 0×0 rect.
    const rectStub = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.isConnected && this.classList.contains('sidebar-row-menu')) {
          return new DOMRect(0, 0, 140, 150)
        }
        return new DOMRect()
      })
    try {
      const { container } = renderMenuRow()
      const row = container.querySelector<HTMLButtonElement>('.sidebar-session-open')
      if (!row) throw new Error('row button not rendered')
      const menu = () => {
        const all = document.querySelectorAll<HTMLDivElement>('.sidebar-row-menu')
        return all[all.length - 1]
      }

      // Near the bottom edge: the menu flips above the pointer.
      fireEvent(
        row,
        new MouseEvent('contextmenu', {
          bubbles: true,
          clientX: 40,
          clientY: window.innerHeight - 10,
        })
      )
      flush()
      await Promise.resolve()
      const flipped = menu()
      if (!flipped) throw new Error('menu not rendered')
      const top = parseFloat(flipped.style.top)
      expect(top + 150).toBeLessThanOrEqual(window.innerHeight - 4)

      fireEvent.keyDown(document, { key: 'Escape' })
      flush()

      // Near the right edge: left is clamped so the menu stays on screen.
      fireEvent(
        row,
        new MouseEvent('contextmenu', {
          bubbles: true,
          clientX: window.innerWidth - 5,
          clientY: 40,
        })
      )
      flush()
      await Promise.resolve()
      const clamped = menu()
      if (!clamped) throw new Error('menu not rendered')
      const left = parseFloat(clamped.style.left)
      expect(left + 140).toBeLessThanOrEqual(window.innerWidth - 4)
    } finally {
      rectStub.mockRestore()
    }
  })

  it('Tab out of the last item closes the menu without trapping focus', async () => {
    const { container } = renderMenuRow()
    const trigger = container.querySelector<HTMLButtonElement>('.sidebar-row-menu-trigger')
    if (!trigger) throw new Error('menu trigger not rendered')
    fireEvent.click(trigger)
    flush()
    await Promise.resolve()
    const all = document.querySelectorAll('.sidebar-row-menu')
    const menu = all[all.length - 1]
    if (!menu) throw new Error('menu not rendered')
    const items = menu.querySelectorAll('.sidebar-row-menu-item')
    const last = items[items.length - 1]
    if (!last) throw new Error('last menu item not rendered')
    // SAFETY: menuitem elements are always focusable HTMLElements.
    ;(last as HTMLElement).focus()

    fireEvent.keyDown(menu, { key: 'Tab' })
    flush()
    expect(menu.isConnected).toBe(false)
    // No forced focus back — Tab moved on naturally.
    expect(document.activeElement).not.toBe(container.querySelector('.sidebar-session-open'))
  })

  it('a right-click on the row opens the menu at the pointer', async () => {
    const { container } = renderMenuRow()
    const row = container.querySelector<HTMLButtonElement>('.sidebar-session-open')
    if (!row) throw new Error('row button not rendered')
    fireEvent(row, new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 80 }))
    flush()
    await Promise.resolve()
    const all = document.querySelectorAll<HTMLDivElement>('.sidebar-row-menu')
    const menu = all[all.length - 1]
    if (!menu) throw new Error('menu not rendered')
    expect(menu.style.left).toBe('40px')
    expect(menu.style.top).toBe('84px')
  })
})
