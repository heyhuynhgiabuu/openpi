import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import {
  updateDurableSessionsArchived,
  updateDurableSessionsDeleted,
} from './durableSessionQueries'
import { deleteNotificationRowsBySessionPaths } from './notificationStore'

/**
 * Durable lifecycle state and inbox rows share openpi.sqlite, so archive/delete
 * commits them atomically. A notification-store failure rolls back the session
 * mutation instead of exposing a live-session/ghost-row mismatch.
 */
export async function archiveDurableSessionsWithNotifications(
  db: SqliteDatabase,
  paths: readonly string[],
  notificationPaths: readonly string[],
  archivedAt: string | null
): Promise<number> {
  let changed = 0
  await db.transaction(async (tx) => {
    changed = await updateDurableSessionsArchived(tx, paths, archivedAt)
    await deleteNotificationRowsBySessionPaths(tx, notificationPaths)
  })
  return changed
}

export async function deleteDurableSessionsWithNotifications(
  db: SqliteDatabase,
  paths: readonly string[],
  notificationPaths: readonly string[],
  deletedAt: string
): Promise<number> {
  let changed = 0
  await db.transaction(async (tx) => {
    changed = await updateDurableSessionsDeleted(tx, paths, deletedAt)
    await deleteNotificationRowsBySessionPaths(tx, notificationPaths)
  })
  return changed
}
