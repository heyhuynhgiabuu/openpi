/**
 * durableMainActivity.ts — the Agent-inbox activity slice of DurableMainHost:
 * the tracker wiring plus the public pass-throughs, extracted to keep
 * durableMainHost.ts under the 300-LOC file budget.
 */
import path from 'node:path'
import type { ExtensionUiContext } from '../../src/lib/extensionUiTypes'
import type { SidecarMessage } from '../pi/hostProtocol'
import { getBrowserAgentBridge } from '../services/browser/browserAgentBridge'
import type { MultiDurableHarness } from '../pi/durable/multiHarnessTypes'
import { durableSessionPath } from './durablePath'
import { createDurableActivity, type DurableActivity } from './durableActivity'
import { createMainExtensionUiGate, type MainExtensionUiGate } from './durableMainUiGate'
import type { DurableMainHostDeps } from './durableMainTypes'
import type { SessionIndexStore } from './sessionIndex'

export interface DurableMainActivity {
  activity: DurableActivity
  /** The global review/policy prompt gate; prompt open/close also feeds the activity tracker. */
  uiGate: MainExtensionUiGate
  /** Re-subscribe to the wanted subset of the harness's open conversations. */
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
  sessionIndex: SessionIndexStore
  hostDeps: DurableMainHostDeps
  emitSidecarMessage: (message: SidecarMessage) => void
}): DurableMainActivity {
  const activity = createDurableActivity({
    getHarness: deps.getHarness,
    sessionIndex: deps.sessionIndex,
    onUpdate: (entry) => deps.hostDeps.onActivityUpdate?.(entry),
    captureNotification: deps.hostDeps.captureNotification,
    log: deps.hostDeps.log,
    onRunSettled: (conversationId) => {
      getBrowserAgentBridge()?.endRun(conversationId)
      void deps
        .getHarness()
        .then((h) => h.clearTurnSkipPreApply(conversationId))
        .catch(() => undefined)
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
    onPrompt: (id, phase, request) => activity.onPrompt(id, phase, request.title),
    resolveGateContext,
  })
  uiGate.bindDurableResolver(async (response) => {
    const harness = await deps.getHarness().catch(() => null)
    return harness ? harness.resolveUiGate(response) : false
  })
  return {
    activity,
    uiGate,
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
