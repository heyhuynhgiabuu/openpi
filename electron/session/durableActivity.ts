/**
 * durableActivity.ts — wires the Agent-inbox activity tracker into the
 * durable main host: subscriptions over `harness.subscribeEvents` (bounded to
 * conversations the user opened this run), session titles from the session
 * index, pushes to the renderer, OS notifications.
 */
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { showSystemNotification } from '../services/notificationHost'
import { createActivityTracker, type ActivityTracker } from './activityTracker'
import { durableSessionPath } from './durablePath'
import type { NotificationCapture } from './notificationCapture'
import { toActivityEvent, type ActivityEntry, type ActivityStatus } from './sessionActivity'
import type { ActivityEvent } from './sessionActivity'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableActivityDeps {
  getHarness: () => Promise<MultiDurableHarness>
  sessionIndex: SessionIndexStore
  onUpdate?: (entry: ActivityEntry) => void
  captureNotification?: (input: NotificationCapture) => Promise<void> | void
  log?: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface DurableActivity {
  setActive: (conversationId: number | null) => void
  markAllViewed: () => void
  /** Report a review/policy prompt open or close; admits the conversation to tracking first when needed. */
  onPrompt: (conversationId: number | undefined, phase: 'start' | 'end', title: string) => void
  /** Drop one conversation from visibility tracking; resolves whether it had been opened this run. */
  removeActivity: (conversationId: number) => Promise<boolean>
  /** Re-admit one conversation after a lifecycle mutation failed, then resync subscriptions. */
  restoreActivity: (conversationId: number) => Promise<void>
  snapshot: () => ActivityEntry[]
  /** Re-subscribe to the wanted subset of the harness's open conversations. */
  resync: (harness: MultiDurableHarness) => void
  close: () => Promise<void>
}

/** Soft cap: only idle conversations can be dropped past this count. */
const MAX_TRACKED_IDLE = 16

const keepStatus = (status: ActivityStatus | undefined): boolean =>
  status !== undefined && status !== 'idle'

// Agent inbox: reduce every conversation the user opened this run into one
// activity status each; the tracker subscribes through the harness so a run
// keeps reporting after the user switches away. Bounding to opened
// conversations matters: listOpenConversationIds also covers imported/migrated
// JSONL sessions, and a watch pages transcripts — hundreds of them would be
// expensive for entries nobody can see.
export function createDurableActivity(deps: DurableActivityDeps): DurableActivity {
  const tracker: ActivityTracker = createActivityTracker({
    subscribe: (conversationId, onEvent) =>
      deps
        .getHarness()
        .then((harness) =>
          harness.subscribeEvents(conversationId, (event) => onEvent(toActivityEvent(event)))
        ),
    resolveMeta: (conversationId) => {
      const sessionPath = durableSessionPath(conversationId)
      const meta = {
        sessionPath,
        title: deps.sessionIndex.getSessionTitle(sessionPath) ?? `Session ${conversationId}`,
      }
      // The canonical workspace key lets the renderer derive the same label
      // the workspace list shows (including the SSH target) and render the
      // remote-workspace chip on a synthesized cross-workspace row.
      const workspacePath = deps.sessionIndex.getDurableWorkspacePath(sessionPath)
      return workspacePath ? { ...meta, workspacePath } : meta
    },
    onUpdate: (entry) => deps.onUpdate?.(entry),
    captureNotification: deps.captureNotification,
    onCaptureError: (conversationId, error) => {
      const detail = error instanceof Error ? error.message : String(error)
      deps.log?.(
        'warn',
        `[notifications] capture failed for session ${durableSessionPath(conversationId)}: ${detail}`
      )
    },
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
  // Conversations the user actually opened or started, oldest → newest.
  // Known limit: this starts empty each launch — a run resumed in the
  // background after an app restart is not tracked until it is opened.
  const openedIds: number[] = []
  let activeId: number | null = null
  const wantedIds = (harness: MultiDurableHarness): number[] => {
    const open = new Set(harness.listOpenConversationIds())
    const statuses = new Map(tracker.snapshot().map((e) => [e.conversationId, e.status]))
    const wanted: number[] = []
    let idleKept = 0
    for (const id of [...openedIds].reverse()) {
      if (!open.has(id)) continue
      const retained = id === activeId || keepStatus(statuses.get(id))
      if (!retained && idleKept >= MAX_TRACKED_IDLE) continue
      wanted.unshift(id)
      if (!retained) idleKept += 1
    }
    return wanted
  }
  const syncWanted = async (harness: MultiDurableHarness): Promise<void> => {
    await tracker.sync(wantedIds(harness))
  }
  // Prompt start/end must apply in order: an end arriving while the start's
  // admission sync is still resolving would otherwise hit an empty entry map
  // and leave the conversation stuck at needs_input. Only a start may admit a
  // conversation — an end for a conversation that was never admitted (e.g. it
  // was archived while the prompt hung) must not resurrect a ghost row.
  const promptChains = new Map<number, Promise<void>>()
  return {
    markAllViewed() {
      tracker.markAllViewed()
    },
    onPrompt(conversationId, phase, title) {
      if (conversationId === undefined) return
      const event: ActivityEvent =
        phase === 'start' ? { type: 'ui_prompt_start', title } : { type: 'ui_prompt_end' }
      const previous = promptChains.get(conversationId) ?? Promise.resolve()
      const next = previous
        .then(async () => {
          if (phase === 'start' && !openedIds.includes(conversationId)) {
            openedIds.push(conversationId)
            try {
              // wantedIds drops conversations the harness does not have open, so an
              // archived/deleted id never reaches the tracker.
              await syncWanted(await deps.getHarness())
            } catch (error) {
              // Roll the admission back so a later start retries the sync.
              const at = openedIds.indexOf(conversationId)
              if (at >= 0) openedIds.splice(at, 1)
              throw error
            }
          }
          tracker.report(conversationId, event)
        })
        .catch((error) => {
          const detail = error instanceof Error ? error.message : String(error)
          deps.log?.('warn', `[activity] prompt ${phase} for ${conversationId} failed: ${detail}`)
        })
      promptChains.set(conversationId, next)
      void next.finally(() => {
        if (promptChains.get(conversationId) === next) promptChains.delete(conversationId)
      })
    },
    setActive(conversationId) {
      activeId = conversationId
      if (conversationId !== null) {
        const at = openedIds.indexOf(conversationId)
        if (at >= 0) openedIds.splice(at, 1)
        openedIds.push(conversationId)
      }
      tracker.setActive(conversationId)
    },
    async removeActivity(conversationId) {
      const at = openedIds.indexOf(conversationId)
      const wasOpened = at >= 0
      if (wasOpened) openedIds.splice(at, 1)
      if (activeId === conversationId) activeId = null
      await tracker.remove(conversationId)
      return wasOpened
    },
    async restoreActivity(conversationId) {
      if (!openedIds.includes(conversationId)) openedIds.push(conversationId)
      await syncWanted(await deps.getHarness())
    },
    snapshot: () => tracker.snapshot(),
    resync(harness) {
      void syncWanted(harness).catch(() => undefined)
    },
    close: () => tracker.close(),
  }
}
