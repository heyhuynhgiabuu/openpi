import type { WebContents } from 'electron'
import {
  IPC,
  type ConversationViewLoadOlderResult,
  type ConversationViewPatch,
  type SessionHistoryPage,
  type SessionTrajectoryResponse,
  type SessionTreeResponse,
} from '../../src/lib/ipc'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import type { ConversationViewMeta } from '../pi/durable/viewProjector'
import type { OpenPiModelsRuntime } from '../services/credentials/modelsRuntime'
import {
  createDurableConversationControl,
  type DurableConversationControl,
} from './durableConversationControl'
import { entriesToSessionHistoryPage } from './durableHistoryAdapter'
import { resolveDurableSessionCwd } from './durableOpen'
import { durableSessionPath } from './durablePath'
import type { SessionIndexStore } from './sessionIndex'

/**
 * ConversationView delta subscription and history-page manager for `DurableMainHost`.
 */

export interface DurableMainViewManager extends DurableConversationControl {
  getSessionHistoryPage(
    conversationId: number,
    options?: { limit?: number; beforeEntryId?: string }
  ): Promise<SessionHistoryPage>
  subscribeConversationView(
    conversationId: number,
    sender: WebContents
  ): Promise<{ conversationId: number; subscribed: boolean }>
  unsubscribeConversationView(conversationId: number, senderId: number): Promise<void>
  subscribeConversationViewListener(
    conversationId: number,
    listener: (patch: ConversationViewPatch) => void
  ): Promise<(() => Promise<void>) | null>
  loadOlderEntries(
    conversationId: number,
    beforeEntryId: number,
    limit?: number
  ): Promise<ConversationViewLoadOlderResult>
  getSessionTree(conversationId: number, leafId?: string): Promise<SessionTreeResponse>
  getSessionTrajectory(conversationId: number, leafId?: string): Promise<SessionTrajectoryResponse>
  cleanupSender(senderId: number): Promise<void>
  closeAll(): Promise<void>
}

export function createDurableMainViewManager(deps: {
  getHarness: () => Promise<MultiDurableHarness>
  getModelsRuntime?: () => Promise<OpenPiModelsRuntime>
  getAgentDir?: () => string
  sessionIndex: SessionIndexStore
  getActiveCwd: () => string | null
  metaForConversation: (conversationId: number) => ConversationViewMeta
  authorizeSubagent?: (
    conversationId: number
  ) => Promise<{ rootConversationId: number; ownerTaskId: number; cwd: string } | null>
  admitConversation?: (conversationId: number) => Promise<boolean>
  onSessionIndexChanged?: () => void
  assertOpen: () => void
}): DurableMainViewManager {
  const viewSubs = new Map<string, () => Promise<void>>()
  const listenerSubs = new Set<() => Promise<void>>()
  const subGenerations = new Map<string, number>()
  let closed = false

  const bumpGen = (key: string): number => {
    const next = (subGenerations.get(key) ?? 0) + 1
    subGenerations.set(key, next)
    return next
  }

  async function ensureOpen(harness: MultiDurableHarness, conversationId: number) {
    const sessionPath = durableSessionPath(conversationId)
    let cwd: string
    if (deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) {
      const rootId = deps.sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
      cwd =
        (await resolveDurableSessionCwd(deps.sessionIndex, conversationId, rootId)) ??
        deps.getActiveCwd() ??
        process.cwd()
      const branchConversationIds = await deps.sessionIndex.listDurableBranchIds(rootId)
      await harness.openConversation({ conversationId, cwd, branchConversationIds })
    } else {
      const subagent = await deps.authorizeSubagent?.(conversationId)
      if (!subagent) throw new Error(`Unauthorized or unknown durable session: ${sessionPath}`)
      cwd = subagent.cwd
      await harness.openConversation({ conversationId, cwd })
    }
    return {
      sessionPath,
      header: {
        sessionId: deps.metaForConversation(conversationId).sessionId,
        cwd,
        startedAt: new Date().toISOString(),
      },
    }
  }

  const conversationControl = createDurableConversationControl({
    getHarness: deps.getHarness,
    getModelsRuntime: deps.getModelsRuntime,
    getAgentDir: deps.getAgentDir,
    sessionIndex: deps.sessionIndex,
    authorizeSubagent: deps.authorizeSubagent,
    admitConversation: deps.admitConversation,
    onSessionIndexChanged: deps.onSessionIndexChanged,
    assertOpen: deps.assertOpen,
  })
  return {
    ...conversationControl,
    async getSessionHistoryPage(conversationId, options): Promise<SessionHistoryPage> {
      const limit = options?.limit ?? 50
      const harness = await deps.getHarness()
      await ensureOpen(harness, conversationId)
      if (options?.beforeEntryId) {
        const beforeNum = Number(options.beforeEntryId)
        if (Number.isSafeInteger(beforeNum) && beforeNum > 0) {
          const older = await harness.loadOlderEntries(conversationId, beforeNum, limit)
          return entriesToSessionHistoryPage(
            older.entries,
            older.hasMoreBefore,
            older.beforeEntryId,
            limit
          )
        }
      }
      const view = await harness.getConversationSnapshot(
        conversationId,
        deps.metaForConversation(conversationId),
        limit
      )
      return entriesToSessionHistoryPage(
        view.entries,
        view.hasMoreBefore,
        view.beforeEntryId,
        limit
      )
    },

    async subscribeConversationView(conversationId, sender) {
      if (closed) return { conversationId, subscribed: false }
      const key = `${sender.id}:${conversationId}`
      const gen = bumpGen(key)
      const existing = viewSubs.get(key)
      if (existing) {
        viewSubs.delete(key)
        await existing().catch(() => undefined)
      }
      const harness = await deps.getHarness()
      await ensureOpen(harness, conversationId)
      if (closed || subGenerations.get(key) !== gen || sender.isDestroyed()) {
        return { conversationId, subscribed: false }
      }
      const stop = await harness.subscribeView(
        conversationId,
        () => deps.metaForConversation(conversationId),
        (patch) => {
          if (!sender.isDestroyed()) {
            sender.send(IPC.CONVERSATION_VIEW_PATCH, patch)
          }
        }
      )
      if (closed || subGenerations.get(key) !== gen || sender.isDestroyed()) {
        await stop().catch(() => undefined)
        return { conversationId, subscribed: false }
      }
      viewSubs.set(key, stop)
      return { conversationId, subscribed: true }
    },

    async unsubscribeConversationView(conversationId, senderId) {
      const key = `${senderId}:${conversationId}`
      bumpGen(key)
      const stop = viewSubs.get(key)
      if (!stop) return
      viewSubs.delete(key)
      await stop().catch(() => undefined)
    },

    async subscribeConversationViewListener(conversationId, listener) {
      if (closed) return null
      const harness = await deps.getHarness()
      await ensureOpen(harness, conversationId)
      if (closed) return null
      const rawStop = await harness.subscribeView(
        conversationId,
        () => deps.metaForConversation(conversationId),
        listener
      )
      if (closed) {
        await rawStop().catch(() => undefined)
        return null
      }
      let stopped = false
      const stop = async (): Promise<void> => {
        if (stopped) return
        stopped = true
        listenerSubs.delete(stop)
        await rawStop().catch(() => undefined)
      }
      listenerSubs.add(stop)
      return stop
    },

    async loadOlderEntries(conversationId, beforeEntryId, limit) {
      const harness = await deps.getHarness()
      await ensureOpen(harness, conversationId)
      return harness.loadOlderEntries(conversationId, beforeEntryId, limit)
    },

    async getSessionTree(conversationId, leafId) {
      const harness = await deps.getHarness()
      const { sessionPath, header } = await ensureOpen(harness, conversationId)
      return harness.getSessionTree(conversationId, sessionPath, header, leafId)
    },

    async getSessionTrajectory(conversationId, leafId) {
      const harness = await deps.getHarness()
      const sessionPath = durableSessionPath(conversationId)
      let cwd: string
      let branchConversationIds: number[] | undefined
      if (deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) {
        const rootId = deps.sessionIndex.getDurableRootConversationId(sessionPath) ?? conversationId
        cwd =
          (await resolveDurableSessionCwd(deps.sessionIndex, conversationId, rootId)) ??
          deps.getActiveCwd() ??
          process.cwd()
        branchConversationIds = await deps.sessionIndex.listDurableBranchIds(rootId)
      } else {
        const subagent = await deps.authorizeSubagent?.(conversationId)
        if (!subagent) throw new Error(`Unauthorized or unknown durable session: ${sessionPath}`)
        cwd = subagent.cwd
      }
      const header = {
        sessionId: deps.metaForConversation(conversationId).sessionId,
        cwd,
        startedAt: new Date().toISOString(),
      }
      return harness.readSessionTrajectory(
        conversationId,
        sessionPath,
        header,
        branchConversationIds,
        leafId
      )
    },

    async cleanupSender(senderId: number): Promise<void> {
      const prefix = `${senderId}:`
      for (const key of subGenerations.keys()) {
        if (key.startsWith(prefix)) bumpGen(key)
      }
      const stops: Array<() => Promise<void>> = []
      for (const [key, stop] of viewSubs) {
        if (key.startsWith(prefix)) {
          viewSubs.delete(key)
          stops.push(stop)
        }
      }
      await Promise.all(stops.map((s) => s().catch(() => undefined)))
    },

    async closeAll(): Promise<void> {
      closed = true
      await Promise.all([
        ...[...viewSubs.values()].map((s) => s().catch(() => undefined)),
        ...[...listenerSubs].map((s) => s().catch(() => undefined)),
      ])
      viewSubs.clear()
      listenerSubs.clear()
      subGenerations.clear()
    },
  }
}
