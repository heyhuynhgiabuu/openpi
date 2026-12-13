import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerSessionArchiveIpc } from '../electron/session/archiveIpc'
import { createActivityTracker } from '../electron/session/activityTracker'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import type { NotificationCapture } from '../electron/session/notificationCapture'
import {
  createNotificationStore,
  type NotificationStore,
} from '../electron/session/notificationStore'
import type { ActivityEvent } from '../electron/session/sessionActivity'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { IPC } from '../src/lib/ipc'

vi.mock('electron', () => ({
  shell: { trashItem: vi.fn() },
}))

vi.mock('../electron/session/worktreeStore', () => ({
  cleanupSessionWorktree: vi.fn(async () => undefined),
  resolveReplacementCwd: vi.fn(async (_db: unknown, _path: string, cwd: string) => cwd),
}))

type IpcHandler = (event: unknown, raw?: unknown) => unknown

const databases: SqliteDatabase[] = []

afterEach(async () => {
  while (databases.length > 0) await databases.pop()?.close()
})

async function openFixture(): Promise<{
  index: SessionIndexStore
  notifications: NotificationStore
}> {
  const db = await openNodeSqliteDatabase(':memory:')
  databases.push(db)
  const index = await SessionIndexStore.open(db)
  // upsertWorkspace canonicalizes the key (`/workspace` resolves to a
  // drive-qualified path on Windows) — the FK inserts must use the key it
  // actually stored, not the input literal.
  const workspaceKey = await index.upsertWorkspace('/workspace')
  for (const [id, rootId, head] of [
    [7, 7, 1],
    [8, 7, 0],
  ] as const) {
    await db.run(
      `insert into sessions(
         path, session_id, cwd, workspace_path, title, created_at, updated_at,
         durable_conversation_id, root_conversation_id, is_branch_head
       ) values (?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?, ?, ?)`,
      `durable://${id}`,
      `session-${id}`,
      workspaceKey,
      workspaceKey,
      `Session ${id}`,
      id,
      rootId,
      head
    )
  }
  return { index, notifications: createNotificationStore(db) }
}

interface TrackerFixture {
  tracker: ReturnType<typeof createActivityTracker>
  emit: (id: number, event: ActivityEvent) => void
  captureStarted: Promise<void>
  releaseCapture: () => void
}

function createTrackerFixture(notifications: NotificationStore, probes?: string[]): TrackerFixture {
  const listeners = new Map<number, (event: ActivityEvent) => void>()
  let releaseCapture: () => void = () => undefined
  let markCaptureStarted: () => void = () => undefined
  const captureGate = new Promise<void>((resolve) => {
    releaseCapture = resolve
  })
  const captureStarted = new Promise<void>((resolve) => {
    markCaptureStarted = resolve
  })
  const captureNotification = (input: NotificationCapture): Promise<void> => {
    markCaptureStarted()
    return captureGate.then(async () => {
      await notifications.insert(input)
    })
  }
  const tracker = createActivityTracker({
    subscribe: async (id, onEvent) => {
      listeners.set(id, onEvent)
      probes?.push(`subscribe:${id}`)
      return async () => {
        probes?.push(`stop:${id}`)
        listeners.delete(id)
      }
    },
    resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `Session ${id}` }),
    onUpdate: () => undefined,
    notify: () => undefined,
    captureNotification,
  })
  return {
    tracker,
    captureStarted,
    releaseCapture,
    emit: (id, event) => listeners.get(id)?.(event),
  }
}

function registerLifecycle(
  index: SessionIndexStore,
  tracker: ReturnType<typeof createActivityTracker>
): {
  handlers: Map<string, IpcHandler>
  abortConversation: ReturnType<typeof vi.fn>
  removeActivity: ReturnType<typeof vi.fn>
  restoreActivity: ReturnType<typeof vi.fn>
} {
  const handlers = new Map<string, IpcHandler>()
  const removeActivity = vi.fn(async (id: number) => {
    await tracker.remove(id)
    return true
  })
  const restoredIds = new Set<number>()
  const restoreActivity = vi.fn(async (id: number) => {
    restoredIds.add(id)
    await tracker.sync([...restoredIds])
  })
  // SAFETY: this lifecycle test uses only abortConversation/removeActivity/restoreActivity.
  const abortConversation = vi.fn(async () => undefined)
  const host = {
    abortConversation,
    removeActivity,
    restoreActivity,
  } as unknown as DurableMainHost
  registerSessionArchiveIpc({
    // SAFETY: the object implements only the handle() surface archiveIpc registers on.
    ipcMain: {
      handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
    } as unknown as Parameters<typeof registerSessionArchiveIpc>[0]['ipcMain'],
    getAgentDir: () => '/unused',
    getSessionIndex: () => index,
    getDurableMainHost: () => host,
    getActiveSessionFile: () => null,
    getActiveCwd: () => null,
    startSession: vi.fn(),
    refreshSessionIndex: vi.fn(),
    emitOutputLine: vi.fn(),
  })
  return { handlers, abortConversation, removeActivity, restoreActivity }
}

describe('durable lifecycle notification cleanup', () => {
  it('drains a capture in flight during delete before atomically removing its row', async () => {
    const { index, notifications } = await openFixture()
    const capture = createTrackerFixture(notifications)
    await capture.tracker.sync([7, 8])
    capture.emit(7, { type: 'agent_start' })
    capture.emit(7, { type: 'agent_settled', aborted: false })
    await capture.captureStarted

    const lifecycle = registerLifecycle(index, capture.tracker)
    const deleteSession = lifecycle.handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')
    const deleting = deleteSession({}, { path: 'durable://7' }) as Promise<{
      deleted: number
      failed: number
    }>
    await vi.waitFor(() => {
      // The delete cannot reach its sqlite mutation until unsubscribe has drained the capture above.
      expect(capture.tracker.snapshot().map((entry) => entry.conversationId)).not.toContain(7)
    })
    // The abort that would otherwise settle the run cannot start until removal has drained.
    expect(lifecycle.abortConversation).not.toHaveBeenCalled()
    capture.releaseCapture()

    await expect(deleting).resolves.toEqual({ deleted: 1, failed: 0 })
    expect(lifecycle.abortConversation).toHaveBeenCalled()
    expect(lifecycle.restoreActivity).not.toHaveBeenCalled()
    expect(await notifications.list()).toEqual([])
    const rows = await index.database.all<{ deleted_at: string | null }>(
      `select deleted_at from sessions where path in ('durable://7', 'durable://8')`
    )
    expect(rows.every((row) => row.deleted_at !== null)).toBe(true)
  })

  it('serializes overlapping deletes so restore cannot reopen a conversation mid-drain', async () => {
    const { index, notifications } = await openFixture()
    await index.database.exec(`
      create trigger reject_notification_delete
      before delete on notification_events
      begin
        select raise(abort, 'notification delete blocked');
      end;
    `)
    // Make target lookup immediate so timing cannot decide whether the queued second
    // operation reaches the drain; the mutation still uses the real store.
    vi.spyOn(index, 'listDurableDeletionTargets').mockImplementation(async () => [8])
    const probes: string[] = []
    const capture = createTrackerFixture(notifications, probes)
    await capture.tracker.sync([8])
    capture.emit(8, { type: 'agent_start' })
    capture.emit(8, { type: 'agent_settled', aborted: false })
    await capture.captureStarted
    probes.length = 0

    const lifecycle = registerLifecycle(index, capture.tracker)
    const deleteSession = lifecycle.handlers.get(IPC.DELETE_SESSION)
    if (!deleteSession) throw new Error('Expected DELETE_SESSION handler')
    const first = Promise.resolve(deleteSession({}, { path: 'durable://8' }))
    await vi.waitFor(() => {
      expect(lifecycle.removeActivity).toHaveBeenCalledTimes(1)
    })
    const second = Promise.resolve(deleteSession({}, { path: 'durable://8' }))
    const firstRejection = expect(first).rejects.toThrow(/notification delete blocked/)
    const secondRejection = expect(second).rejects.toThrow(/notification delete blocked/)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(lifecycle.removeActivity).toHaveBeenCalledTimes(1)
    capture.releaseCapture()
    await Promise.all([firstRejection, secondRejection])
    expect(probes).toEqual(['stop:8', 'subscribe:8', 'stop:8', 'subscribe:8'])
  })

  it('rolls back the lifecycle mutation when notification deletion fails and restores live tracking', async () => {
    const { index, notifications } = await openFixture()
    await notifications.insert({
      conversationId: 7,
      sessionPath: 'durable://7',
      kind: 'finished',
      title: 'Session 7',
      reason: null,
      snippet: 'done',
    })
    await index.database.exec(`
      create trigger reject_notification_delete
      before delete on notification_events
      begin
        select raise(abort, 'notification delete blocked');
      end;
    `)
    const capture = createTrackerFixture(notifications)
    capture.releaseCapture()
    await capture.tracker.sync([7, 8])

    const lifecycle = registerLifecycle(index, capture.tracker)
    const archive = lifecycle.handlers.get(IPC.ARCHIVE_SESSIONS)
    if (!archive) throw new Error('Expected ARCHIVE_SESSIONS handler')
    await expect(archive({}, { paths: ['durable://7'] })).rejects.toThrow(
      /notification delete blocked/
    )

    expect(lifecycle.restoreActivity.mock.calls).toEqual([[7], [8]])
    expect(
      capture.tracker
        .snapshot()
        .map((entry) => entry.conversationId)
        .sort((a, b) => a - b)
    ).toEqual([7, 8])
    capture.emit(7, { type: 'agent_start' })
    expect(capture.tracker.snapshot().find((entry) => entry.conversationId === 7)?.status).toBe(
      'running'
    )
    const rows = await index.database.all<{ archived_at: string | null }>(
      `select archived_at from sessions where path in ('durable://7', 'durable://8')`
    )
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.archived_at === null)).toBe(true)
    expect(await notifications.list()).toHaveLength(1)
  })
})
