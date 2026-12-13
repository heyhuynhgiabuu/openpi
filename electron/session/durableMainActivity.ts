/**
 * durableMainActivity.ts — the Agent-inbox activity slice of DurableMainHost:
 * the tracker wiring plus the public pass-throughs, extracted to keep
 * durableMainHost.ts under the 300-LOC file budget.
 */
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { createDurableActivity, type DurableActivity } from './durableActivity'
import type { DurableMainHostDeps } from './durableMainTypes'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableMainActivity {
  activity: DurableActivity
  /** Re-subscribe to the wanted subset of the harness's open conversations. */
  resync: (harness: MultiDurableHarness) => void
  snapshot: () => ReturnType<DurableActivity['snapshot']>
  markAllViewed: () => void
  remove: (conversationId: number) => Promise<boolean>
  restore: (conversationId: number) => Promise<void>
  close: () => Promise<void>
}

export function createDurableMainActivity(deps: {
  getHarness: () => Promise<MultiDurableHarness>
  sessionIndex: SessionIndexStore
  hostDeps: DurableMainHostDeps
}): DurableMainActivity {
  const activity = createDurableActivity({
    getHarness: deps.getHarness,
    sessionIndex: deps.sessionIndex,
    onUpdate: (entry) => deps.hostDeps.onActivityUpdate?.(entry),
    captureNotification: deps.hostDeps.captureNotification,
    log: deps.hostDeps.log,
  })
  return {
    activity,
    resync: activity.resync,
    snapshot: activity.snapshot,
    markAllViewed: activity.markAllViewed,
    remove: activity.removeActivity,
    restore: activity.restoreActivity,
    close: activity.close,
  }
}
