/**
 * durableActivity.ts — wires the Agent-inbox activity tracker into the
 * durable main host: subscriptions over `harness.subscribeEvents` (bounded to
 * conversations the user opened this run), session titles from the session
 * index, pushes to the renderer, OS notifications.
 */
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { createActivityTracker, type ActivityTracker } from './activityTracker'
import { durableSessionPath } from './durablePath'
import type { NotificationCapture } from './notificationCapture'
import { toActivityEvent, type ActivityEntry, type ActivityStatus } from './sessionActivity'
import type { ActivityEvent } from './sessionActivity'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableActivityDeps {
  getHarness: () => Promise<MultiDurableHarness>
  sessionIndex: SessionIndexStore
  /** Optional opener for authorized sessions with rehydrated gates after app restart. */
  ensureConversationOpen?: (
    harness: MultiDurableHarness,
    conversationId: number
  ) => Promise<boolean>
  onUpdate?: (entry: ActivityEntry) => void
  captureNotification?: (input: NotificationCapture) => Promise<void> | void
  showSystemNotification?: (
    key: 'notifyAgentStatus' | 'notifyErrors',
    title: string,
    body: string
  ) => void
  log?: (level: 'info' | 'warn' | 'error', text: string) => void
  /** Called when a conversation's run settles — used to release the browser control lock. */
  onRunSettled?: (conversationId: number) => void
}

export interface DurableActivity {
  setActive: (conversationId: number | null) => void
  markAllViewed: () => void
  /** Report a review/policy prompt open or close; admits the conversation to tracking first when needed. */
  onPrompt: (conversationId: number | undefined, phase: 'start' | 'end', title: string) => void
  /** Ensure a conversation (or its owning root) is open in harness and subscribed before waking a gate. */
  admitConversation: (conversationId: number) => Promise<boolean>
  /** Drop one conversation from visibility tracking; resolves whether it had been opened this run. */
  removeActivity: (conversationId: number) => Promise<boolean>
  /** Re-admit one conversation after a lifecycle mutation failed, then resync subscriptions. */
  restoreActivity: (conversationId: number) => Promise<void>
  /** Clear the removal mark once the mutation settled; the session index is authoritative from then on. */
  endRemoval: (conversationId: number) => void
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
      deps.getHarness().then((harness) =>
        harness.subscribeEvents(conversationId, (event) => {
          const parsed = toActivityEvent(event)
          if (parsed.type === 'agent_settled') deps.onRunSettled?.(conversationId)
          onEvent(parsed)
        })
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
      deps.showSystemNotification?.(key, entry.title, body)
    },
  })
  // Conversations the user opened this run or rehydrated via durable gates, oldest → newest.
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
  const removedIds = new Set<number>()
  const promptTargets = new Map<number, number>()
  const pendingPrompts = new Map<number, Set<number>>()
  const promptChains = new Map<number, Promise<void>>()
  const inFlightAdmissions = new Map<number, Promise<boolean>>()
  const isBlockedTarget = (target: number): boolean =>
    removedIds.has(target) ||
    deps.sessionIndex.isDurableSessionArchivedOrDeleted(durableSessionPath(target))

  const resolvePromptTarget = async (
    conversationId: number,
    harness: MultiDurableHarness
  ): Promise<number | null> => {
    if (harness.listOpenConversationIds().includes(conversationId)) return conversationId
    const sessionPath = durableSessionPath(conversationId)
    if (deps.sessionIndex.isDurableSessionArchivedOrDeleted(sessionPath)) return null
    if (
      typeof deps.sessionIndex.isAuthorizedDurableSession === 'function' &&
      deps.sessionIndex.isAuthorizedDurableSession(sessionPath)
    ) {
      return conversationId
    }
    const root = deps.sessionIndex.getDurableRootConversationId(sessionPath)
    if (root !== null) return root
    if (typeof harness.resolveSubagentOwnership === 'function') {
      const owned = await harness.resolveSubagentOwnership(conversationId).catch(() => null)
      return owned?.rootConversationId ?? null
    }
    return null
  }
  const ensureAdmitted = (harness: MultiDurableHarness, target: number): Promise<boolean> => {
    const inFlight = inFlightAdmissions.get(target)
    if (inFlight) return inFlight
    const run = (async (): Promise<boolean> => {
      if (isBlockedTarget(target)) return false
      if (!harness.listOpenConversationIds().includes(target)) {
        if (!deps.ensureConversationOpen) return false
        const opened = await deps.ensureConversationOpen(harness, target)
        if (!opened || isBlockedTarget(target)) return false
      }
      const at = openedIds.indexOf(target)
      const wasOpened = at >= 0
      if (wasOpened) openedIds.splice(at, 1)
      openedIds.push(target)
      try {
        // Always await syncWanted so any in-flight subscribeEvents started by resync() settles first.
        await syncWanted(harness)
      } catch (error) {
        if (!wasOpened) {
          const idx = openedIds.indexOf(target)
          if (idx >= 0) openedIds.splice(idx, 1)
        }
        throw error
      }
      if (isBlockedTarget(target)) {
        const idx = openedIds.indexOf(target)
        if (idx >= 0) openedIds.splice(idx, 1)
        await tracker.remove(target)
        return false
      }
      return true
    })().finally(() => {
      if (inFlightAdmissions.get(target) === run) inFlightAdmissions.delete(target)
    })
    inFlightAdmissions.set(target, run)
    return run
  }
  const enqueueChain = <T>(conversationId: number, work: () => Promise<T>): Promise<T> => {
    const previous = promptChains.get(conversationId) ?? Promise.resolve()
    const run = previous.then(work)
    const settled = run.then(
      () => undefined,
      () => undefined
    )
    promptChains.set(conversationId, settled)
    void settled.finally(() => {
      if (promptChains.get(conversationId) === settled) promptChains.delete(conversationId)
    })
    return run
  }
  return {
    markAllViewed() {
      tracker.markAllViewed()
    },
    admitConversation(conversationId) {
      return enqueueChain(conversationId, async () => {
        const harness = await deps.getHarness()
        const target =
          promptTargets.get(conversationId) ?? (await resolvePromptTarget(conversationId, harness))
        if (target === null) return false
        return ensureAdmitted(harness, target)
      })
    },
    onPrompt(conversationId, phase, title) {
      if (conversationId === undefined) return
      const event: ActivityEvent =
        phase === 'start' ? { type: 'ui_prompt_start', title } : { type: 'ui_prompt_end' }
      void enqueueChain(conversationId, async () => {
        const harness = await deps.getHarness()
        let target = promptTargets.get(conversationId)
        if (target === undefined) {
          const resolved = await resolvePromptTarget(conversationId, harness)
          if (resolved === null) {
            deps.log?.(
              'info',
              `[activity] prompt ${phase} for ${conversationId} has no open or root conversation; ignoring`
            )
            return
          }
          target = resolved
          if (target !== conversationId) promptTargets.set(conversationId, target)
        }
        if (phase === 'start') {
          const admitted = await ensureAdmitted(harness, target)
          if (!admitted) return
          let pending = pendingPrompts.get(target)
          const wasEmpty = !pending || pending.size === 0
          if (!pending) pendingPrompts.set(target, (pending = new Set()))
          pending.add(conversationId)
          if (wasEmpty) tracker.report(target, event)
        } else {
          const pending = pendingPrompts.get(target)
          if (!pending || pending.size === 0) {
            tracker.report(target, event)
          } else {
            pending.delete(conversationId)
            if (pending.size === 0) {
              pendingPrompts.delete(target)
              tracker.report(target, event)
            }
          }
          promptTargets.delete(conversationId)
        }
      }).catch((error) => {
        const detail = error instanceof Error ? error.message : String(error)
        deps.log?.('warn', `[activity] prompt ${phase} for ${conversationId} failed: ${detail}`)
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
      removedIds.add(conversationId)
      pendingPrompts.delete(conversationId)
      const at = openedIds.indexOf(conversationId)
      const wasOpened = at >= 0
      if (wasOpened) openedIds.splice(at, 1)
      if (activeId === conversationId) activeId = null
      await tracker.remove(conversationId)
      return wasOpened
    },
    endRemoval(conversationId) {
      removedIds.delete(conversationId)
    },
    async restoreActivity(conversationId) {
      removedIds.delete(conversationId)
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
