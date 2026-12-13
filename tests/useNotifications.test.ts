import { createRoot } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNotifications } from '../src/hooks/useNotifications'
import type { NotificationItem, NotificationSnapshot } from '../src/lib/ipc'

const item = (id: number, readAt: string | null = null): NotificationItem => ({
  id,
  conversationId: id,
  sessionPath: `durable://${id}`,
  kind: 'finished',
  title: `Session ${id}`,
  reason: null,
  snippet: `snippet ${id}`,
  createdAt: '2026-02-01T00:00:00.000Z',
  readAt,
})

describe('useNotifications singleton', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'openpi')
  })

  it('seeds once, survives consumer unmounts, applies pushes, and optimistically marks read', async () => {
    let push: ((snapshot: NotificationSnapshot) => void) | undefined
    let resolveMark: (() => void) | undefined
    const markRead = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveMark = resolve
        })
    )
    const api = {
      listNotifications: async () => [item(1)],
      notificationUnreadCount: async () => 1,
      markNotificationsRead: markRead,
      markAllNotificationsRead: async () => undefined,
      onNotificationsUpdate: (cb: (snapshot: NotificationSnapshot) => void) => {
        push = cb
        return () => {
          push = undefined
        }
      },
    }
    // Only the notification methods the hook consumes are stubbed.
    Object.defineProperty(window, 'openpi', { value: api, configurable: true, writable: true })

    let first: ReturnType<typeof useNotifications> | undefined
    createRoot((dispose) => {
      first = useNotifications()
      return dispose
    })()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first?.items().map((row) => row.id)).toEqual([1])
    expect(first?.unreadCount()).toBe(1)

    let second: ReturnType<typeof useNotifications> | undefined
    createRoot((dispose) => {
      second = useNotifications()
      return dispose
    })
    expect(second).toBe(first)

    push?.({ items: [item(2), item(1)], unreadCount: 2 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first?.items().map((row) => row.id)).toEqual([2, 1])
    expect(first?.unreadCount()).toBe(2)

    const marking = first?.markRead([1])
    await Promise.resolve()
    expect(markRead).toHaveBeenCalledWith([1])
    expect(first?.items().find((row) => row.id === 1)?.readAt).not.toBeNull()
    expect(first?.unreadCount()).toBe(1)
    resolveMark?.()
    await marking
  })
})
