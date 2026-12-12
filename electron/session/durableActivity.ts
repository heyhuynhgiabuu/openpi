/**
 * durableActivity.ts — wires the Agent-inbox activity tracker into the
 * durable main host: subscription over `harness.subscribeEvents`, session
 * titles from the session index, pushes to the renderer, OS notifications.
 */
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { showSystemNotification } from '../services/notificationHost'
import { createActivityTracker, type ActivityTracker } from './activityTracker'
import { durableSessionPath } from './durablePath'
import { toActivityEvent, type ActivityEntry } from './sessionActivity'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableActivityDeps {
  getHarness: () => Promise<MultiDurableHarness>
  sessionIndex: SessionIndexStore
  onUpdate?: (entry: ActivityEntry) => void
}

export interface DurableActivity {
  tracker: ActivityTracker
  /** Re-subscribe to the harness's current open-conversation set. */
  resync: (harness: MultiDurableHarness) => void
}

// Agent inbox: reduce every tracked conversation's event stream into one
// activity status each; the tracker subscribes through the harness so a run
// keeps reporting after the user switches away from it.
export function createDurableActivity(deps: DurableActivityDeps): DurableActivity {
  const tracker = createActivityTracker({
    subscribe: (conversationId, onEvent) =>
      deps
        .getHarness()
        .then((harness) =>
          harness.subscribeEvents(conversationId, (event) => onEvent(toActivityEvent(event)))
        ),
    resolveMeta: (conversationId) => {
      const sessionPath = durableSessionPath(conversationId)
      return {
        sessionPath,
        title: deps.sessionIndex.getSessionTitle(sessionPath) ?? `Session ${conversationId}`,
      }
    },
    onUpdate: (entry) => deps.onUpdate?.(entry),
    notify: (entry) => {
      const key = entry.status === 'error' ? 'notifyErrors' : 'notifyAgentStatus'
      const body =
        entry.status === 'error'
          ? (entry.reason ?? 'Run failed')
          : entry.status === 'needs_input'
            ? (entry.reason ?? 'Waiting for input')
            : 'Finished — review pending'
      showSystemNotification(key, entry.title, body)
    },
  })
  return {
    tracker,
    resync: (harness) =>
      void tracker.sync(harness.listOpenConversationIds()).catch(() => undefined),
  }
}
