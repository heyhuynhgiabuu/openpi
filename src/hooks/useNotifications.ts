/**
 * useNotifications — renderer mirror of the persisted sqlite inbox. One
 * never-disposed singleton seeds list+count, applies snapshot pushes, and
 * performs optimistic read mutations while main remains authoritative.
 */
import { createRoot, createSignal, onSettled, runWithOwner, type Accessor } from 'solid-js'
import type { NotificationItem, NotificationSnapshot } from '../lib/ipc'

export interface NotificationsStore {
  items: Accessor<NotificationItem[]>
  unreadCount: Accessor<number>
  markRead: (ids: readonly number[]) => Promise<void>
  markAllRead: () => Promise<void>
  refresh: () => Promise<void>
}

let singleton: NotificationsStore | null = null

function createNotificationsStore(): NotificationsStore {
  const [items, setItems] = createSignal<NotificationItem[]>([])
  const [unreadCount, setUnreadCount] = createSignal(0)
  // A push invalidates an in-flight seed: every push is post-commit and later
  // commits push again, so an older invoke result must never overwrite it.
  let revision = 0

  const applySnapshot = (snapshot: NotificationSnapshot): void => {
    revision += 1
    setItems(snapshot.items)
    setUnreadCount(snapshot.unreadCount)
  }

  const refresh = async (): Promise<void> => {
    const api = window.openpi
    if (!api?.listNotifications || !api?.notificationUnreadCount) return
    const request = ++revision
    try {
      const [nextItems, nextUnreadCount] = await Promise.all([
        api.listNotifications(),
        api.notificationUnreadCount(),
      ])
      if (request !== revision) return
      setItems(nextItems)
      setUnreadCount(nextUnreadCount)
    } catch {
      // The panel renders its empty state if main is restarting; the next push re-seeds it.
    }
  }

  onSettled(() => {
    const api = window.openpi
    if (!api?.onNotificationsUpdate) return
    void refresh()
    return api.onNotificationsUpdate(applySnapshot)
  })

  const markRead = async (ids: readonly number[]): Promise<void> => {
    const unique = [...new Set(ids)]
    if (unique.length === 0) return
    const api = window.openpi
    if (!api?.markNotificationsRead) return
    const readAt = new Date().toISOString()
    const wanted = new Set(unique)
    const optimistic = items().map((row) =>
      wanted.has(row.id) && row.readAt === null ? { ...row, readAt } : row
    )
    setItems(optimistic)
    setUnreadCount(optimistic.filter((row) => row.readAt === null).length)
    try {
      await api.markNotificationsRead(unique)
    } catch (error) {
      void refresh()
      throw error
    }
  }

  const markAllRead = async (): Promise<void> => {
    const api = window.openpi
    if (!api?.markAllNotificationsRead) return
    const readAt = new Date().toISOString()
    setItems(items().map((row) => (row.readAt === null ? { ...row, readAt } : row)))
    setUnreadCount(0)
    try {
      await api.markAllNotificationsRead()
    } catch (error) {
      void refresh()
      throw error
    }
  }

  return { items, unreadCount, markRead, markAllRead, refresh }
}

export function useNotifications(): NotificationsStore {
  return (singleton ??= runWithOwner(null, () => createRoot(() => createNotificationsStore())))
}
