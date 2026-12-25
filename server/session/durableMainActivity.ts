/**
 * durableMainActivity.ts — the Agent-inbox activity slice of DurableMainHost:
 * the tracker wiring plus the public pass-throughs, extracted to keep
 * durableMainHost.ts under the 300-LOC file budget.
 */
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExtensionUiContext } from '../../src/lib/extensionUiTypes'
import type { SidecarMessage } from '../pi/hostProtocol'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { resolveSubagentOwnershipInStore } from '../pi/durable/subagentOwnership'
import { durableSessionPath } from './durablePath'
import { createDurableActivity, type DurableActivity } from './durableActivity'
import { createMainExtensionUiGate, type MainExtensionUiGate } from './durableMainUiGate'
import type { DurableMainHostDeps } from './durableMainTypes'
import { ensureAuthorizedConversationOpen, syncDurableBackgroundSessionRow } from './durableOpen'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableMainActivity {
  activity: DurableActivity
  uiGate: MainExtensionUiGate
  isGateConversationAllowed: (conversationId: number) => Promise<boolean>
  resync: (harness: MultiDurableHarness) => void
  snapshot: () => ReturnType<DurableActivity['snapshot']>
  markAllViewed: () => void
  onPrompt: (conversationId: number | undefined, phase: 'start' | 'end', title: string) => void
  remove: (conversationId: number) => Promise<boolean>
  restore: (conversationId: number) => Promise<void>
  endRemoval: (conversationId: number) => void
  close: () => Promise<void>
}

export function createDurableMainActivity(deps: {
  getHarness: () => Promise<MultiDurableHarness>
  getActiveConversationId?: () => number | null
  sessionIndex: SessionIndexStore
  hostDeps: DurableMainHostDeps
  emitSidecarMessage: (message: SidecarMessage) => void
}): DurableMainActivity {
  const isGateConversationAllowed = async (conversationId: number): Promise<boolean> => {
    if (!deps.hostDeps.isWorkspaceRegistered) return true
    const sessionPath = durableSessionPath(conversationId)
    let rootId: number | null = null
    if (deps.sessionIndex.isAuthorizedDurableSession(sessionPath)) {
      rootId = conversationId
    } else {
      const owned = await resolveSubagentOwnershipInStore(
        deps.hostDeps.unifiedDb.storage,
        conversationId,
        BACKGROUND_CONTEXT
      ).catch(() => null)
      rootId = owned?.rootConversationId ?? null
    }
    if (rootId === null) return false
    const rootPath = durableSessionPath(rootId)
    if (
      !deps.sessionIndex.isAuthorizedDurableSession(rootPath) ||
      deps.sessionIndex.isDurableSessionArchivedOrDeleted(rootPath)
    ) {
      return false
    }
    const wsPath = deps.sessionIndex.getDurableWorkspacePath(rootPath)
    if (!wsPath) return false
    try {
      return Boolean(await deps.hostDeps.isWorkspaceRegistered(wsPath))
    } catch {
      return false
    }
  }
  const activity = createDurableActivity({
    getHarness: deps.getHarness,
    sessionIndex: deps.sessionIndex,
    isTargetAllowed: (target) => isGateConversationAllowed(target),
    ensureConversationOpen: (harness, id) =>
      ensureAuthorizedConversationOpen(id, harness, deps.sessionIndex),
    onUpdate: (entry) => deps.hostDeps.onActivityUpdate?.(entry),
    captureNotification: deps.hostDeps.captureNotification,
    showSystemNotification: deps.hostDeps.showSystemNotification,
    log: deps.hostDeps.log,
    onRunSettled: (conversationId) => {
      void deps
        .getHarness()
        .then(async (harness) => {
          await harness.clearTurnSkipPreApply(conversationId)
          if (deps.getActiveConversationId?.() !== conversationId) {
            await syncDurableBackgroundSessionRow(
              conversationId,
              harness,
              deps.sessionIndex,
              deps.hostDeps.onSessionIndexChanged
            )
          }
        })
        .catch((error) => {
          const detail = error instanceof Error ? error.message : String(error)
          deps.hostDeps.log(
            'warn',
            `[durable] background settle sync failed for ${conversationId}: ${detail}`
          )
        })
    },
  })
  const resolveGateContext = async (
    conversationId: number
  ): Promise<ExtensionUiContext | undefined> => {
    const harness = await deps.getHarness().catch(() => null)
    const owned = harness
      ? await harness.resolveSubagentOwnership(conversationId).catch(() => null)
      : null
    const rootId = owned ? owned.rootConversationId : conversationId
    const sessionPath = durableSessionPath(rootId)
    const sessionTitle = deps.sessionIndex.getSessionTitle(sessionPath) ?? undefined
    const workspacePath = deps.sessionIndex.getDurableWorkspacePath(sessionPath) ?? undefined
    const workspaceName = workspacePath ? path.basename(workspacePath) || workspacePath : undefined
    const ctx: ExtensionUiContext = { conversationId }
    if (rootId !== conversationId) {
      ctx.rootConversationId = rootId
      ctx.subagentName = `#${conversationId}`
    }
    if (sessionTitle) ctx.sessionTitle = sessionTitle
    if (workspaceName) ctx.workspaceName = workspaceName
    if (workspacePath) ctx.workspacePath = workspacePath
    return ctx
  }

  const uiGate = createMainExtensionUiGate({
    emitSidecarMessage: deps.emitSidecarMessage,
    log: deps.hostDeps.log,
    isGateConversationAllowed,
    onPrompt: (id, phase, request) => activity.onPrompt(id, phase, request.title),
    resolveGateContext,
  })
  uiGate.bindDurableResolver(async (response) => {
    const harness = await deps.getHarness().catch(() => null)
    if (!harness) return false
    const knownId = uiGate.getDurableGateConversationId(response.id)
    const needPending = knownId === undefined || response.rememberScope === 'always'
    const pending = needPending ? await harness.listPendingUiGates().catch(() => []) : []
    const targetId = knownId ?? pending.find((gate) => gate.gateId === response.id)?.conversationId
    if (targetId === undefined || !(await isGateConversationAllowed(targetId))) return false
    const admitIds = new Set<number>([targetId])
    if (response.rememberScope === 'always') {
      for (const gate of pending) admitIds.add(gate.conversationId)
    }
    const allowedIds: number[] = []
    for (const id of admitIds) {
      if (id === targetId || (await isGateConversationAllowed(id))) allowedIds.push(id)
    }
    await Promise.all(allowedIds.map((id) => activity.admitConversation(id).catch(() => false)))
    return harness.resolveUiGate(response)
  })
  return {
    activity,
    uiGate,
    isGateConversationAllowed,
    resync: activity.resync,
    snapshot: activity.snapshot,
    markAllViewed: activity.markAllViewed,
    onPrompt: activity.onPrompt,
    remove: activity.removeActivity,
    restore: activity.restoreActivity,
    endRemoval: activity.endRemoval,
    close: activity.close,
  }
}
