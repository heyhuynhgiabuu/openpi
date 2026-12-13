import { createMemo, type Accessor } from 'solid-js'
import { NOTABLE_ACTIVITY_STATUSES } from '../lib/ipc'
import { useSessionActivity } from './useSessionActivity'

/**
 * Distinct sessions in a notable attention state. Counts every notable entry,
 * not just listed ones — it summarizes Needs attention, which is
 * workspace-independent. Archived and deleted sessions can't inflate it:
 * lifecycle IPC drops their tracker entries, whose final idle push clears them.
 */
export function useAttentionCount(): Accessor<number> {
  const activity = useSessionActivity()
  return createMemo(
    () =>
      new Set(
        activity()
          .filter((entry) => NOTABLE_ACTIVITY_STATUSES.has(entry.status))
          .map((entry) => entry.sessionPath)
      ).size
  )
}
