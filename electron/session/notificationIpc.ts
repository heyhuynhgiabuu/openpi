import type { IpcMain } from 'electron'
import {
  IPC,
  markNotificationsReadSchema,
  notificationListSchema,
  notificationUnreadCountSchema,
} from '../../src/lib/ipc'
import type { NotificationStore } from './notificationStore'

interface NotificationIpcDeps {
  ipcMain: IpcMain
  getNotificationStore: () => NotificationStore | null
  /** Push a fresh bounded snapshot after a renderer-visible mutation. */
  onChanged?: () => Promise<void> | void
}

/** Notifications inbox IPC. Rows are main-owned sqlite state; preload validates both directions. */
export function registerNotificationIpc(deps: NotificationIpcDeps): void {
  const emitChanged = (): void => {
    try {
      void Promise.resolve(deps.onChanged?.()).catch(() => undefined)
    } catch {
      // A push failure must not turn an already-committed read mutation into an IPC failure.
    }
  }

  deps.ipcMain.handle(IPC.NOTIFICATIONS_LIST, async () => {
    const rows = (await deps.getNotificationStore()?.list()) ?? []
    return notificationListSchema.parse(rows)
  })

  deps.ipcMain.handle(IPC.NOTIFICATIONS_UNREAD_COUNT, async () => {
    const count = (await deps.getNotificationStore()?.unreadCount()) ?? 0
    return notificationUnreadCountSchema.parse(count)
  })

  deps.ipcMain.handle(IPC.NOTIFICATIONS_MARK_READ, async (_event, raw) => {
    const { ids } = markNotificationsReadSchema.parse(raw)
    await deps.getNotificationStore()?.markRead(ids)
    emitChanged()
  })

  deps.ipcMain.handle(IPC.NOTIFICATIONS_MARK_ALL_READ, async () => {
    await deps.getNotificationStore()?.markAllRead()
    emitChanged()
  })
}
