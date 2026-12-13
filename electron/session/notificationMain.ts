import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { NotificationSnapshot, OutputLine } from '../../src/lib/ipc'
import { notificationSnapshotSchema } from '../../src/lib/ipc'
import type { NotificationCapture } from './notificationCapture'
import { createNotificationStore, type NotificationStore } from './notificationStore'

interface NotificationMainWiringDeps {
  sendSnapshot: (snapshot: NotificationSnapshot) => void
  emitOutputLine: (line: OutputLine) => void
}

/**
 * Main-process notification wiring: owns the store handle, validated snapshot
 * pushes, and capture insertion. Kept out of main.ts so app startup remains an
 * assembly file rather than accumulating feature implementations.
 */
export function createNotificationMainWiring(deps: NotificationMainWiringDeps) {
  let store: NotificationStore | null = null

  const emitNotificationsChanged = async (): Promise<void> => {
    if (!store) return
    try {
      deps.sendSnapshot(notificationSnapshotSchema.parse(await store.snapshot()))
    } catch (error) {
      deps.emitOutputLine({
        level: 'warn',
        text: `[notifications] snapshot push failed: ${error instanceof Error ? error.message : String(error)}`,
        ts: Date.now(),
      })
    }
  }

  return {
    open(db: SqliteDatabase): void {
      store = createNotificationStore(db)
    },
    getStore: (): NotificationStore | null => store,
    emitNotificationsChanged,
    async captureNotification(input: NotificationCapture): Promise<void> {
      if (!store) return
      await store.insert(input)
      await emitNotificationsChanged()
    },
  }
}
