import type { TaskGraph, TaskGraphNode } from '@earendil-works/pi-durable'
import type {
  OpenPiConversationEntry,
  OpenPiSubagentNode,
} from '../../../src/lib/ipc/conversationView'
import type { BackgroundSubagentEntry, SubagentRegistryState } from './subagentControl'
import type { ForegroundSubagentEntry } from './subagentForeground'
import { asRecord, indexForegroundEntryHints, type EntryToolHint } from './viewSubagentHints'

/**
 * Pure projection of pi-durable `TaskGraph` + `SubagentRegistryDoc` (background + foreground)
 * + bounded current-window `entries` fallback into `OpenPiSubagentNode[]`.
 *
 * Anti-ghost invariant: a foreground task absent from `taskGraph.tasks` NEVER projects as
 * active (`running`/`pending`/`waiting`/`completing`); any stale `'running'` registry record
 * is reconciled from matching `toolResult` entries or marked `'aborted'`.
 */

function reconcileTerminalStatus(
  run: ForegroundSubagentEntry,
  hint: EntryToolHint | undefined
): 'completed' | 'failed' | 'aborted' {
  if (run.status === 'completed' || run.status === 'failed' || run.status === 'aborted') {
    return run.status
  }
  if (hint) {
    if (hint.status === 'aborted') return 'aborted'
    if (hint.status === 'failed' || hint.isError) return 'failed'
    return 'completed'
  }
  return 'aborted'
}

function isSubagentTaskNode(node: TaskGraphNode): boolean {
  return node.kind.startsWith('openpi.subagent') || node.conversations.length > 0
}

function isRegistryState(
  input: SubagentRegistryState | Readonly<Record<string, BackgroundSubagentEntry>> | undefined
): input is SubagentRegistryState {
  return Boolean(input && 'agents' in input && asRecord(input.agents))
}

export function projectSubagents(
  rootConversationId: number,
  taskGraph?: TaskGraph,
  subagentRegistry?: SubagentRegistryState | Readonly<Record<string, BackgroundSubagentEntry>>,
  entries?: readonly OpenPiConversationEntry[]
): OpenPiSubagentNode[] {
  const agentsMap: Readonly<Record<string, BackgroundSubagentEntry>> = isRegistryState(
    subagentRegistry
  )
    ? subagentRegistry.agents
    : (subagentRegistry ?? {})
  const foregroundRunsMap: Readonly<Record<string, ForegroundSubagentEntry>> = isRegistryState(
    subagentRegistry
  )
    ? (subagentRegistry.foregroundRuns ?? {})
    : {}

  const entryHints = indexForegroundEntryHints(entries)
  const nodes = taskGraph ? Object.values(taskGraph.tasks) : []
  const ownedConvs = new Set<number>([rootConversationId])

  let changed = true
  while (changed) {
    changed = false
    for (const node of nodes) {
      if (ownedConvs.has(Number(node.conversationId))) {
        for (const childConv of node.conversations) {
          const cid = Number(childConv)
          if (!ownedConvs.has(cid)) {
            ownedConvs.add(cid)
            changed = true
          }
        }
      }
    }
  }

  const activeConvIds = new Set<number>()
  for (const node of nodes) {
    if (
      node.state.status === 'running' ||
      node.state.status === 'pending' ||
      node.state.status === 'waiting' ||
      node.state.status === 'completing'
    ) {
      activeConvIds.add(Number(node.conversationId))
    }
  }

  const byAnchorTask = new Map<number, BackgroundSubagentEntry>()
  const byChildConv = new Map<number, BackgroundSubagentEntry>()
  for (const entry of Object.values(agentsMap)) {
    byAnchorTask.set(Number(entry.anchorTaskId), entry)
    byChildConv.set(Number(entry.conversationId), entry)
  }

  const fgByTask = new Map<number, ForegroundSubagentEntry>()
  const fgByChildConv = new Map<number, ForegroundSubagentEntry>()
  for (const run of Object.values(foregroundRunsMap)) {
    fgByTask.set(Number(run.taskId), run)
    fgByChildConv.set(Number(run.conversationId), run)
  }

  const subagents: OpenPiSubagentNode[] = []
  const seenTaskIds = new Set<number>()
  const seenChildConvIds = new Set<number>()

  for (const node of nodes) {
    const convId = Number(node.conversationId)
    if (!ownedConvs.has(convId)) continue
    if (!isSubagentTaskNode(node)) continue
    const taskId = Number(node.id)
    const childConversationIds = node.conversations.map((c) => Number(c))
    const regEntry =
      byAnchorTask.get(taskId) ??
      childConversationIds.map((cid) => byChildConv.get(cid)).find((e) => e !== undefined)
    if (regEntry?.status === 'stopped' && node.kind === 'openpi.subagent.anchor') continue

    const primaryChild = childConversationIds[0]
    const fgEntry =
      fgByTask.get(taskId) ??
      (primaryChild !== undefined ? fgByChildConv.get(primaryChild) : undefined)
    const entryHint = primaryChild !== undefined ? entryHints.get(primaryChild) : undefined
    const childStatus: 'idle' | 'running' | undefined =
      primaryChild !== undefined
        ? activeConvIds.has(primaryChild)
          ? 'running'
          : 'idle'
        : undefined

    const projected: OpenPiSubagentNode = {
      taskId,
      kind: node.kind,
      conversationId: convId,
      childConversationIds,
      status: node.state.status,
      background: node.background,
      abortRequested: node.abortRequested,
    }
    if (node.owner !== undefined) projected.ownerTaskId = Number(node.owner)
    if ('phase' in node.state) projected.phase = node.state.phase
    if (regEntry?.name) projected.name = regEntry.name
    const title = fgEntry?.title ?? entryHint?.title
    if (title) projected.title = title
    if (regEntry !== undefined) projected.preset = regEntry.preset
    else if (fgEntry !== undefined) projected.preset = fgEntry.preset
    else if (entryHint?.preset !== undefined) projected.preset = entryHint.preset
    const taskPreview = fgEntry?.taskPreview ?? entryHint?.taskPreview
    if (taskPreview) projected.taskPreview = taskPreview
    if (childStatus !== undefined) projected.childStatus = childStatus
    const startedAt = regEntry?.startedAt ?? fgEntry?.startedAt
    if (startedAt !== undefined) projected.startedAt = startedAt
    const model = regEntry?.model ?? fgEntry?.model
    if (model) projected.model = model
    const thinkingLevel = regEntry?.thinkingLevel ?? fgEntry?.thinkingLevel
    if (thinkingLevel) projected.thinkingLevel = thinkingLevel
    if (fgEntry?.failoverTrail?.length) projected.failoverTrail = fgEntry.failoverTrail

    seenTaskIds.add(taskId)
    for (const cid of childConversationIds) seenChildConvIds.add(cid)
    subagents.push(projected)
  }

  const historical: OpenPiSubagentNode[] = []

  // Merge persisted foreground runs whose ToolTask already left TaskGraph (reconciled terminal).
  for (const run of Object.values(foregroundRunsMap)) {
    const taskId = Number(run.taskId)
    const childConvId = Number(run.conversationId)
    if (seenTaskIds.has(taskId) || seenChildConvIds.has(childConvId)) continue
    const hint = entryHints.get(childConvId)
    const status = reconcileTerminalStatus(run, hint)
    const projected: OpenPiSubagentNode = {
      taskId,
      kind: 'openpi.subagent.foreground',
      conversationId: rootConversationId,
      childConversationIds: [childConvId],
      status,
      background: false,
      abortRequested: status === 'aborted',
      preset: run.preset ?? hint?.preset ?? null,
      childStatus: 'idle',
      startedAt: run.startedAt,
    }
    const title = run.title ?? hint?.title
    if (title) projected.title = title
    const taskPreview = run.taskPreview || hint?.taskPreview
    if (taskPreview) projected.taskPreview = taskPreview
    if (run.failure) projected.failure = run.failure
    if (run.model) projected.model = run.model
    if (run.thinkingLevel) projected.thinkingLevel = run.thinkingLevel
    if (run.failoverTrail?.length) projected.failoverTrail = run.failoverTrail
    const completedAt = run.completedAt ?? (hint && hint.timestamp > 0 ? hint.timestamp : undefined)
    if (completedAt !== undefined) projected.completedAt = completedAt
    seenTaskIds.add(taskId)
    seenChildConvIds.add(childConvId)
    historical.push(projected)
  }

  // Legacy pre-PR session fallback from the already-loaded entries window (zero DB scans).
  for (const [childConvId, hint] of entryHints) {
    if (seenChildConvIds.has(childConvId) || byChildConv.has(childConvId)) continue
    const status: 'completed' | 'failed' | 'aborted' =
      hint.status === 'aborted'
        ? 'aborted'
        : hint.status === 'failed' || hint.isError
          ? 'failed'
          : 'completed'
    const projected: OpenPiSubagentNode = {
      taskId: -hint.entryId,
      kind: 'openpi.subagent.foreground',
      conversationId: rootConversationId,
      childConversationIds: [childConvId],
      status,
      background: false,
      abortRequested: status === 'aborted',
      preset: hint.preset ?? null,
      childStatus: 'idle',
    }
    if (hint.title) projected.title = hint.title
    if (hint.taskPreview) projected.taskPreview = hint.taskPreview
    if (hint.timestamp > 0) projected.completedAt = hint.timestamp
    historical.push(projected)
    seenChildConvIds.add(childConvId)
  }

  subagents.sort((a, b) => a.taskId - b.taskId)
  historical.sort((a, b) => {
    const timeDiff = (b.completedAt ?? b.startedAt ?? 0) - (a.completedAt ?? a.startedAt ?? 0)
    return timeDiff !== 0 ? timeDiff : b.taskId - a.taskId
  })
  return [...subagents, ...historical]
}
