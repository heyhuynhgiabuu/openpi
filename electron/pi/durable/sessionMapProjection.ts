import type { EntryRecord } from '@earendil-works/pi-durable'
import type {
  Branch,
  ForkPoint,
  SessionTrajectoryResponse,
  SessionTreeResponse,
  TrajectoryRow,
  TreeEntryNode,
} from '../../../src/lib/ipc'
import { ORCHESTRATOR_REVIEW_ENTRY_KIND } from './orchestratorDoc'
import type { SessionFileHeader } from './sessionFile'
import {
  entryTimestampMs,
  extractTrajectoryUsage,
  recordSchema,
  toIsoTimestamp,
  toTreeEntryNode,
} from './sessionMapHelpers'
import { isBranchMarker, placeTree, type Placed } from './sessionTree'

/** Pure projection of durable multi-branch histories into Session Map & Trajectory Ledger. */

interface VisibleNode {
  id: string
  lineId: string
  sourceId: number
  parentId: string | null
  histories: number[]
  isBash: boolean
  timestampMs: number | null
  treeNode: TreeEntryNode
}

function isHiddenPlaced(node: Placed): boolean {
  return (
    isBranchMarker(node) ||
    (node.item.type === 'custom' && node.item.body.customType === ORCHESTRATOR_REVIEW_ENTRY_KIND) ||
    node.item.role === 'toolResult' ||
    node.item.role === 'system'
  )
}

function buildVisibleGraph(
  header: SessionFileHeader,
  histories: readonly (readonly EntryRecord[])[]
) {
  const entryById = new Map<number, EntryRecord>()
  for (const history of histories) {
    for (const entry of history) entryById.set(Number(entry.id), entry)
  }
  const placed = placeTree(header, histories)
  const placedByLine = new Map<string, Placed>(placed.map((p) => [p.lineId, p]))
  const hasNonInfoForSource = new Set<number>()
  for (const p of placed) {
    if (!isHiddenPlaced(p) && p.item.type !== 'session_info') {
      hasNonInfoForSource.add(Number(p.item.source))
    }
  }
  const lineToVisibleId = new Map<string, string>()
  const nodes: VisibleNode[] = []
  const byId = new Map<string, VisibleNode>()
  const byLineId = new Map<string, VisibleNode>()

  const resolveParent = (rawParentLine: string | null): string | null => {
    let cursor = rawParentLine
    const seen = new Set<string>()
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor)
      const mapped = lineToVisibleId.get(cursor)
      if (mapped !== undefined) return mapped
      cursor = placedByLine.get(cursor)?.parent ?? null
    }
    return null
  }

  for (const p of placed) {
    if (isHiddenPlaced(p)) continue
    const sourceId = Number(p.item.source)
    const id =
      p.item.type === 'session_info' && hasNonInfoForSource.has(sourceId)
        ? `${sourceId}:info`
        : String(sourceId)
    const parentId = resolveParent(p.parent)
    const tsMs = entryTimestampMs(entryById.get(sourceId), p.item.timestamp)
    const timestamp = toIsoTimestamp(tsMs, p.item.timestamp)
    const vNode: VisibleNode = {
      id,
      lineId: p.lineId,
      sourceId,
      parentId,
      histories: p.histories,
      isBash: p.item.role === 'bashExecution',
      timestampMs: tsMs,
      treeNode: toTreeEntryNode(p, id, parentId, timestamp),
    }
    lineToVisibleId.set(p.lineId, id)
    nodes.push(vNode)
    byId.set(id, vNode)
    byLineId.set(p.lineId, vNode)
  }
  return { nodes, byId, byLineId, entryById }
}

function resolveActiveLeafId(
  graph: ReturnType<typeof buildVisibleGraph>,
  historyCount: number,
  requestedLeafId?: string
): string | null {
  if (requestedLeafId) {
    const direct = graph.byId.get(requestedLeafId) ?? graph.byLineId.get(requestedLeafId)
    if (direct) return direct.id
  }
  const activeIndex = historyCount - 1
  if (activeIndex < 0) return null
  for (let i = graph.nodes.length - 1; i >= 0; i -= 1) {
    const node = graph.nodes[i]
    if (node && node.histories.includes(activeIndex)) return node.id
  }
  return null
}

function traceRootPath(leafId: string, byId: Map<string, VisibleNode>): VisibleNode[] {
  const chain: VisibleNode[] = []
  const seen = new Set<string>()
  let cursor: string | null = leafId
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor)
    const node = byId.get(cursor)
    if (!node) break
    chain.unshift(node)
    cursor = node.parentId
  }
  return chain
}

export function buildDurableSessionTree(params: {
  sessionPath: string
  header: SessionFileHeader
  histories: readonly (readonly EntryRecord[])[]
  leafId?: string
}): SessionTreeResponse {
  const { sessionPath, header, histories, leafId } = params
  const graph = buildVisibleGraph(header, histories)
  if (graph.nodes.length === 0) {
    return { sessionPath, branches: [], forkPoints: [], activeLeafId: null }
  }
  const childrenOf = new Map<string | null, VisibleNode[]>()
  for (const node of graph.nodes) {
    const list = childrenOf.get(node.parentId) ?? []
    list.push(node)
    childrenOf.set(node.parentId, list)
  }
  const collectLeaves = (startId: string): string[] => {
    const leaves: string[] = []
    const stack = [startId]
    const visited = new Set<string>()
    while (stack.length > 0) {
      const current = stack.pop()
      if (!current || visited.has(current)) continue
      visited.add(current)
      const kids = childrenOf.get(current)
      if (!kids?.length) leaves.push(current)
      else for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i].id)
    }
    return leaves
  }
  const forkPoints: ForkPoint[] = []
  for (const [parentId, kids] of childrenOf) {
    if (parentId === null || kids.length <= 1) continue
    forkPoints.push({
      entryId: parentId,
      childLeaves: kids.flatMap((kid) => collectLeaves(kid.id)),
      branchCount: kids.length,
    })
  }
  const branches: Branch[] = (childrenOf.get(null) ?? []).flatMap((root) =>
    collectLeaves(root.id).map((leaf) => ({
      leafId: leaf,
      nodes: traceRootPath(leaf, graph.byId).map((n) => n.treeNode),
    }))
  )
  return {
    sessionPath,
    branches,
    forkPoints,
    activeLeafId: resolveActiveLeafId(graph, histories.length, leafId),
  }
}

export function buildDurableSessionTrajectory(params: {
  sessionPath: string
  header: SessionFileHeader
  histories: readonly (readonly EntryRecord[])[]
  leafId?: string
}): SessionTrajectoryResponse {
  const { sessionPath, header, histories, leafId } = params
  const graph = buildVisibleGraph(header, histories)
  const activeLeafId = resolveActiveLeafId(graph, histories.length, leafId)
  if (!activeLeafId) return { sessionPath, activeLeafId: null, rows: [] }
  let lastUserMs: number | null = null
  const rows: TrajectoryRow[] = traceRootPath(activeLeafId, graph.byId).map((vNode) => {
    const node = vNode.treeNode
    const msg = recordSchema.safeParse(graph.entryById.get(vNode.sourceId)?.model?.[0])
    const msgData = msg.success ? msg.data : undefined
    if (node.role === 'user' && !vNode.isBash && vNode.timestampMs !== null) {
      lastUserMs = vNode.timestampMs
    }
    const isAssistantTurn = node.role === 'assistant' && !vNode.isBash
    const u = extractTrajectoryUsage(isAssistantTurn ? msgData?.usage : undefined)
    return {
      entryId: node.id,
      parentId: node.parentId,
      type: node.type,
      role: node.role ?? null,
      timestamp: node.timestamp,
      preview: node.contentPreview ?? node.summary ?? node.name ?? node.modelId ?? '',
      freedTokens: node.tokensBefore ?? null,
      navigable: node.type === 'message',
      model: (typeof msgData?.model === 'string' && msgData.model) || node.modelId || null,
      provider: typeof msgData?.provider === 'string' && msgData.provider ? msgData.provider : null,
      inputTokens: u.input,
      outputTokens: u.output,
      cacheReadTokens: u.cacheRead,
      cacheWriteTokens: u.cacheWrite,
      totalTokens: u.total,
      durationMs:
        isAssistantTurn && lastUserMs !== null && vNode.timestampMs !== null
          ? Math.max(0, vNode.timestampMs - lastUserMs)
          : 0,
      cost: u.cost,
    }
  })
  return { sessionPath, activeLeafId, rows }
}
