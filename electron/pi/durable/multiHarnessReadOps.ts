import type { Context } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import { readAll } from './branches'
import { conversationIdOf } from './ids'
import { hydrateBranchConversations, type TrackedConversation } from './multiHarnessOps'
import { writeSessionTree, type SessionFileHeader } from './sessionFile'
import { buildDurableSessionTrajectory, buildDurableSessionTree } from './sessionMapProjection'

/**
 * Read-only inspection and export helpers for `MultiDurableHarness`.
 */

export async function exportTrackedConversation(
  entry: TrackedConversation,
  targetPath: string,
  header: SessionFileHeader,
  ctx: Context
) {
  return writeSessionTree(targetPath, header, await readAll(entry.branches, ctx))
}

export async function treeForTrackedConversation(
  entry: TrackedConversation,
  sessionPath: string,
  header: SessionFileHeader,
  leafId: string | undefined,
  ctx: Context
) {
  return buildDurableSessionTree({
    sessionPath,
    header,
    histories: await readAll(entry.branches, ctx),
    leafId,
  })
}

export async function trajectoryForTrackedConversation(
  entry: TrackedConversation,
  sessionPath: string,
  header: SessionFileHeader,
  leafId: string | undefined,
  ctx: Context
) {
  return buildDurableSessionTrajectory({
    sessionPath,
    header,
    histories: await readAll(entry.branches, ctx),
    leafId,
  })
}

/** Pure read-only trajectory load without tracking, MCP sync, or `harness.resume()`. */
export async function readConversationTrajectoryOnly(
  harness: Harness,
  conversationId: number,
  sessionPath: string,
  header: SessionFileHeader,
  branchConversationIds: readonly number[] | undefined,
  leafId: string | undefined,
  ctx: Context
) {
  const activeConv = await harness.conversation(conversationIdOf(conversationId), ctx)
  if (!activeConv) throw new Error(`Durable conversation ${conversationId} not found in store`)
  const branches = await hydrateBranchConversations(
    harness,
    activeConv,
    branchConversationIds,
    undefined,
    ctx
  )
  return buildDurableSessionTrajectory({
    sessionPath,
    header,
    histories: await readAll(branches, ctx),
    leafId,
  })
}
