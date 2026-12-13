import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { NotificationPanel } from '../src/components/sidebar/NotificationInbox'
import type { NotificationItem, NotificationKind } from '../src/lib/ipc'

let seq = 0
function item(kind: NotificationKind, readAt: string | null = null): NotificationItem {
  seq += 1
  return {
    id: seq,
    conversationId: seq,
    sessionPath: `durable://${seq}`,
    kind,
    title: `${kind} session`,
    reason: kind === 'finished' ? null : `${kind} reason`,
    snippet: `${kind} snippet`,
    createdAt: new Date(Date.now() - seq * 60_000).toISOString(),
    readAt,
  }
}

function renderPanel(overrides: Partial<Parameters<typeof NotificationPanel>[0]> = {}) {
  const readAt = '2026-02-01T00:00:00.000Z'
  const props = {
    items: [item('finished'), item('needs_input', readAt), item('error')],
    unreadCount: 2,
    onOpen: vi.fn(),
    onMarkAllRead: vi.fn(),
    ...overrides,
  }
  return { props, ...render(() => <NotificationPanel {...props} />) }
}

describe('NotificationPanel', () => {
  it('renders distinct kind labels and opens the clicked row', () => {
    const { container, props } = renderPanel()
    expect(container.querySelectorAll('.notification-row')).toHaveLength(3)
    expect(container.querySelector('[data-kind="finished"]')?.textContent).toContain('Finished')
    expect(container.querySelector('[data-kind="needs_input"]')?.textContent).toContain(
      'Needs input'
    )
    expect(container.querySelector('[data-kind="error"]')?.textContent).toContain('Error')
    expect(container.querySelectorAll('[data-unread]')).toHaveLength(2)

    const first = container.querySelector<HTMLButtonElement>('.notification-row')
    if (!first) throw new Error('notification row not rendered')
    // No overriding aria-label: the title, compact time, kind, and snippet remain spoken content.
    expect(first.getAttribute('aria-label')).toBeNull()
    fireEvent.click(first)
    expect(props.onOpen).toHaveBeenCalledWith(props.items[0])
  })

  it('filters to unread rows and exposes a clear unread empty state', () => {
    const { container, getByRole } = renderPanel({
      items: [item('finished', '2026-02-01')],
      unreadCount: 0,
    })
    const unread = getByRole('button', { name: /Unread/ })
    fireEvent.click(unread)
    flush()
    expect(unread.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelectorAll('.notification-row')).toHaveLength(0)
    expect(container.textContent).toContain('No unread notifications.')
    fireEvent.click(getByRole('button', { name: 'All' }))
    flush()
    expect(container.querySelectorAll('.notification-row')).toHaveLength(1)
  })

  it('shows the all empty state and disables Mark all read at zero', () => {
    const { getByRole } = renderPanel({ items: [], unreadCount: 0 })
    expect(getByRole('status').textContent).toContain('No notifications yet')
    const markAll = getByRole('button', { name: 'Mark all read' })
    expect(markAll instanceof HTMLButtonElement && markAll.disabled).toBe(true)
  })

  it('invokes Mark all read when unread rows exist', () => {
    const { getByRole, props } = renderPanel()
    fireEvent.click(getByRole('button', { name: 'Mark all read' }))
    expect(props.onMarkAllRead).toHaveBeenCalledOnce()
  })
})
