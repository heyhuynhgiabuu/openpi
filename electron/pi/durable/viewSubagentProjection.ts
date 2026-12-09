import type { TaskGraph, TaskGraphNode } from '@earendil-works/pi-durable'
import type { OpenPiSubagentNode } from '../../../src/lib/ipc/conversationView'
import type { BackgroundSubagentEntry } from './subagentControl'

/** Pure projection of pi-durable `TaskGraph` + `SubagentRegistryDoc` into `OpenPiSubagentNode[]`. */

export function projectSubagents(
  rootConversationId: number,
  taskGraph?: TaskGraph,
  subagentRegistry?: Readonly<Record<string, BackgroundSubagentEntry>>
): OpenPiSubagentNode[] {
  if (!taskGraph) return []
  const nodes = Object.values(taskGraph.tasks)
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
  for (const entry of Object.values(subagentRegistry ?? {})) {
    byAnchorTask.set(Number(entry.anchorTaskId), entry)
    byChildConv.set(Number(entry.conversationId), entry)
  }

  const subagents: OpenPiSubagentNode[] = []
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
    if (regEntry !== undefined) projected.preset = regEntry.preset
    if (childStatus !== undefined) projected.childStatus = childStatus
    if (regEntry?.startedAt !== undefined) projected.startedAt = regEntry.startedAt
    subagents.push(projected)
  }
  return subagents.sort((a, b) => a.taskId - b.taskId)
}

function isSubagentTaskNode(node: TaskGraphNode): boolean {
  return node.kind.startsWith('openpi.subagent') || node.conversations.length > 0
}
